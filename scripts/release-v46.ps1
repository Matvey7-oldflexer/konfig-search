param(
    [switch]$DryRun,
    [switch]$Yes,
    [switch]$NoPause,
    [switch]$SkipTests,
    [switch]$SkipBackup,
    [switch]$RebuildSnapshot,
    [switch]$SyncDnsRemote,
    [switch]$SmokeOnly,
    [int]$D1WriteBudgetCap = 85000
)

$ErrorActionPreference = "Stop"
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}

try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {}

function Import-WindowsSystemProxy {
    if ($env:HTTPS_PROXY -or $env:HTTP_PROXY -or $env:https_proxy -or $env:http_proxy) { return }
    try {
        $reg = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
        if ($reg -and $reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
            $raw = [string]$reg.ProxyServer
            $proxy = $raw
            if ($raw -match "https=([^;]+)") { $proxy = $Matches[1] }
            elseif ($raw -match "http=([^;]+)") { $proxy = $Matches[1] }
            if ($proxy -and $proxy -notmatch "^[a-zA-Z]+://") { $proxy = "http://$proxy" }
            if ($proxy) {
                $env:HTTP_PROXY = $proxy
                $env:HTTPS_PROXY = $proxy
                Write-Host "Using Windows system proxy: $proxy" -ForegroundColor DarkGray
            }
        }
    } catch {}
}

function Assert-LastExit([string]$StepName) {
    if ($LASTEXITCODE -ne 0) {
        throw "Step failed ($StepName) with exit code $LASTEXITCODE"
    }
}

function Test-TransientNetworkError([string]$Text) {
    if (-not $Text) { return $false }
    $low = $Text.ToLowerInvariant()
    foreach ($m in @(
        "fetch failed",
        "econnreset",
        "socket disconnected",
        "etimedout",
        "eai_again",
        "connectivity issue",
        "enotfound",
        "econnrefused",
        "undici",
        "502 bad gateway",
        "503 service unavailable",
        "504 gateway timeout"
    )) {
        if ($low.Contains($m)) { return $true }
    }
    return $false
}

function Invoke-ExternalWithRetry(
    [string]$StepName,
    [string]$Exe,
    [string[]]$ArgList,
    [int]$MaxAttempts = 6,
    [switch]$SilentOnSuccess
) {
    $lastCode = 1
    $lastLines = @()
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        $captured = @()
        $prevEap = $ErrorActionPreference
        try {
            $ErrorActionPreference = "Continue"
            $rawOut = & $Exe @ArgList 2>&1
            $lastCode = $LASTEXITCODE
            foreach ($item in @($rawOut)) {
                $line = if ($item -is [System.Management.Automation.ErrorRecord]) {
                    if ($item.Exception -and $item.Exception.Message) { [string]$item.Exception.Message } else { "" }
                } else {
                    [string]$item
                }
                if ($line -and $line -ne "System.Management.Automation.RemoteException") {
                    $captured += $line
                }
            }
        } finally {
            $ErrorActionPreference = $prevEap
        }
        $lastLines = $captured
        $joined = ($captured -join "`n")
        if ($lastCode -eq 0) {
            if (-not $SilentOnSuccess -and $captured.Count -gt 0) {
                $captured | Out-Host
            }
            return [pscustomobject]@{ ExitCode = 0; Output = $captured }
        }
        if ($attempt -lt $MaxAttempts -and (Test-TransientNetworkError $joined)) {
            $delay = [Math]::Min($attempt * 2, 6)
            Write-Host ("Transient Cloudflare network error in {0} (attempt {1}/{2}); retrying in {3}s..." -f $StepName, $attempt, $MaxAttempts, $delay) -ForegroundColor DarkYellow
            Start-Sleep -Seconds $delay
            continue
        }
        if ($captured.Count -gt 0) {
            $captured | Out-Host
        }
        break
    }
    return [pscustomobject]@{ ExitCode = $lastCode; Output = $lastLines }
}

function ConvertFrom-CliJson([string[]]$Lines) {
    $cleanLines = @($Lines | Where-Object { $_ -and ($_ -notmatch '^\s*\[cf-retry\]') })
    $text = ($cleanLines -join "`n").Trim()
    if (-not $text) { return $null }
    try {
        return ($text | ConvertFrom-Json)
    } catch {}
    $pos = 0
    while ($pos -lt $text.Length) {
        $idx = $text.IndexOfAny([char[]]@('[', '{'), $pos)
        if ($idx -lt 0) { break }
        try {
            return ($text.Substring($idx) | ConvertFrom-Json)
        } catch {
            $pos = $idx + 1
        }
    }
    return $null
}

function Invoke-HttpTextWithRetry(
    [string]$Url,
    [string]$Method = "GET",
    [string]$JsonBody = "",
    [int]$MaxAttempts = 8
) {
    $lastErr = $null
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        try {
            $reqParams = @{
                Uri             = $Url
                Method          = $Method
                TimeoutSec      = 25
                UseBasicParsing = $true
            }
            if ($JsonBody) {
                $reqParams["ContentType"] = "application/json; charset=utf-8"
                $reqParams["Body"] = [System.Text.Encoding]::UTF8.GetBytes($JsonBody)
            }
            $resp = Invoke-WebRequest @reqParams
            $bodyText = ""
            if ($resp.RawContentStream -and $resp.RawContentStream.CanSeek) {
                $resp.RawContentStream.Position = 0
                $reader = New-Object System.IO.StreamReader($resp.RawContentStream, [System.Text.Encoding]::UTF8)
                try {
                    $bodyText = $reader.ReadToEnd()
                } finally {
                    $reader.Dispose()
                }
            }
            if (-not $bodyText -and $resp.Content) {
                $bodyText = [string]$resp.Content
            }
            return [pscustomobject]@{
                StatusCode = [int]$resp.StatusCode
                Headers    = $resp.Headers
                Content    = $bodyText
            }
        } catch {
            $lastErr = $_
            if ($attempt -lt $MaxAttempts) {
                $delay = [Math]::Min($attempt, 3)
                Write-Host ("Transient HTTP error on {0} ({1}/{2}); retrying in {3}s..." -f $Url, $attempt, $MaxAttempts, $delay) -ForegroundColor DarkYellow
                Start-Sleep -Seconds $delay
            }
        }
    }
    if ($lastErr) { throw $lastErr }
    throw "HTTP request failed: $Url"
}

$scriptExitCode = 0
$origSendMetrics = $env:WRANGLER_SEND_METRICS
$origAccountId = $env:CLOUDFLARE_ACCOUNT_ID
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$rootDir = Split-Path -Parent $scriptDir
$baseUrl = "https://konfig-search.otahaku082.workers.dev"

Push-Location $rootDir
try {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}

    Write-Host "=== KONFIG v4.6 - Combined Release Deploy (Update 1 + Update 2) ===" -ForegroundColor Cyan

    $nodeExe = (Get-Command node -ErrorAction Stop).Source
    $pythonExe = (Get-Command python -ErrorAction Stop).Source
    $wranglerJs = Join-Path $rootDir "node_modules\wrangler\bin\wrangler.js"
    $retryPreload = Join-Path $rootDir "scripts\cf-fetch-retry.cjs"
    $wranglerNodePrefix = if (Test-Path $retryPreload) { @("--require", $retryPreload, $wranglerJs) } else { @($wranglerJs) }

    if (-not (Test-Path $wranglerJs)) {
        Write-Host "[0/7] Installing npm dependencies (npm ci)..." -ForegroundColor Yellow
        & npm.cmd ci | Out-Host
        Assert-LastExit "npm ci"
    } else {
        Write-Host "[0/7] Toolchain ready (node, python, wrangler)." -ForegroundColor DarkGray
    }

    $backupFile = ""
    if (-not $SmokeOnly) {
        if (-not $SkipTests) {
            Write-Host "`n[1/7] Running local pre-release verification gates..." -ForegroundColor Yellow
            if ($RebuildSnapshot) {
                Write-Host "Rebuilding static snapshot shards..." -ForegroundColor DarkCyan
                & $pythonExe scripts\generate_static_snapshot.py | Out-Host
                Assert-LastExit "generate_static_snapshot.py"
            }

            Get-ChildItem -Path (Join-Path $rootDir "static") -Filter "*.js" | ForEach-Object {
                & $nodeExe --check $_.FullName | Out-Host
                Assert-LastExit "node --check $($_.Name)"
            }
            Push-Location (Join-Path $rootDir "worker")
            try {
                & npm.cmd run typecheck | Out-Host
                Assert-LastExit "npm run typecheck"
                & npm.cmd test | Out-Host
                Assert-LastExit "npm test"
            } finally {
                Pop-Location
            }

            & $pythonExe -B -m unittest discover -s tests -v | Out-Host
            Assert-LastExit "python unittest"

            & $pythonExe scripts\verify_fresh_db.py | Out-Host
            Assert-LastExit "verify_fresh_db.py"

            & $nodeExe $wranglerJs deploy --dry-run | Out-Host
            Assert-LastExit "wrangler deploy --dry-run"
        } else {
            Write-Host "`n[1/7] Local verification gates skipped (-SkipTests)." -ForegroundColor DarkYellow
        }

        if ($DryRun) {
            Write-Host "`n[DRY-RUN] All verification & bundle gates PASSED. Remote Cloudflare state unchanged." -ForegroundColor Green
            return
        }

        Import-WindowsSystemProxy
        $env:WRANGLER_SEND_METRICS = "false"

        Write-Host "`n[2/7] Checking Cloudflare auth & remote D1 quota (konfig-db)..." -ForegroundColor Yellow
    $whoRes = Invoke-ExternalWithRetry -StepName "wrangler whoami" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("whoami", "--json")) -MaxAttempts 6 -SilentOnSuccess
    $whoText = ($whoRes.Output -join "`n")
    $whoJson = if ($whoRes.ExitCode -eq 0) { ConvertFrom-CliJson $whoRes.Output } else { $null }
    $isLoggedIn = ($whoJson -and ($whoJson.loggedIn -ne $false))
    $needsLogin = (-not $isLoggedIn) -and (
        $whoText -match "not authenticated|logged in|oauth|wrangler login" -or
        ($whoJson -and $whoJson.loggedIn -eq $false)
    )
    if ($whoRes.ExitCode -ne 0 -and -not $needsLogin) {
        if (Test-TransientNetworkError $whoText) {
            throw "Step failed (wrangler whoami) after 6 network retries. Check VPN / internet access to api.cloudflare.com."
        }
        $needsLogin = $true
    }
    if ($needsLogin) {
        Write-Host "Not authenticated. Running wrangler login..." -ForegroundColor Magenta
        $loginArgs = @($wranglerNodePrefix + @("login"))
        & $nodeExe @loginArgs | Out-Host
        Assert-LastExit "wrangler login"
        $whoRes = Invoke-ExternalWithRetry -StepName "wrangler whoami" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("whoami", "--json")) -MaxAttempts 6 -SilentOnSuccess
        if ($whoRes.ExitCode -ne 0) {
            throw "Step failed (wrangler whoami after login) with exit code $($whoRes.ExitCode)"
        }
        $whoJson = ConvertFrom-CliJson $whoRes.Output
    }
    if (-not $env:CLOUDFLARE_ACCOUNT_ID -and $whoJson -and $whoJson.accounts -and $whoJson.accounts.Count -gt 0 -and $whoJson.accounts[0].id) {
        $env:CLOUDFLARE_ACCOUNT_ID = [string]$whoJson.accounts[0].id
    }

    $dbInfoRes = Invoke-ExternalWithRetry -StepName "wrangler d1 info" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "info", "konfig-db", "--json")) -MaxAttempts 6 -SilentOnSuccess
    if ($dbInfoRes.ExitCode -ne 0) {
        $dbErr = ($dbInfoRes.Output -join "`n")
        if ($dbErr -match "7404|could not be found") {
            Write-Host "Remote D1 konfig-db (b0296dc9-5d90-4666-8374-b887fa7fec46) not found in active account." -ForegroundColor Yellow
            if ($Yes) {
                throw "Wrong Cloudflare account selected; run 'npx wrangler logout' and 'npx wrangler login' under otahaku082 account."
            }
            $ansSw = Read-Host "Switch Cloudflare account now (wrangler logout + login)? [Y/n]"
            if ($ansSw -and ($ansSw.Trim().ToLowerInvariant() -notin @("y", "yes", "д", "да"))) {
                throw "Aborted: wrong Cloudflare account."
            }
            $logoutArgs = @($wranglerNodePrefix + @("logout"))
            & $nodeExe @logoutArgs | Out-Host
            Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue
            $loginArgs = @($wranglerNodePrefix + @("login"))
            & $nodeExe @loginArgs | Out-Host
            Assert-LastExit "wrangler login"
            $dbInfoRes = Invoke-ExternalWithRetry -StepName "wrangler d1 info" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "info", "konfig-db", "--json")) -MaxAttempts 6 -SilentOnSuccess
            if ($dbInfoRes.ExitCode -ne 0) {
                if ($dbInfoRes.Output.Count -gt 0) { $dbInfoRes.Output | Out-Host }
                throw "Remote D1 konfig-db still unreachable (exit $($dbInfoRes.ExitCode))."
            }
        } else {
            if ($dbInfoRes.Output.Count -gt 0) { $dbInfoRes.Output | Out-Host }
            throw "Step failed (wrangler d1 info) with exit code $($dbInfoRes.ExitCode)"
        }
    }

    $dbInfoJson = ConvertFrom-CliJson $dbInfoRes.Output
    $rowsRead24h = if ($dbInfoJson -and $null -ne $dbInfoJson.rows_read_24h) { [int64]$dbInfoJson.rows_read_24h } else { 0 }
    $rowsWritten24h = if ($dbInfoJson -and $null -ne $dbInfoJson.rows_written_24h) { [int64]$dbInfoJson.rows_written_24h } else { 0 }
    $dbSizeBytes = if ($dbInfoJson -and $null -ne $dbInfoJson.database_size) { [int64]$dbInfoJson.database_size } else { 0 }
    $headroom = [int64]$D1WriteBudgetCap - $rowsWritten24h

    Write-Host ("Remote D1 konfig-db verified: size={0} bytes, rows_read_24h={1}, rows_written_24h={2}, cap={3}, headroom={4}" -f `
        $dbSizeBytes, $rowsRead24h, $rowsWritten24h, $D1WriteBudgetCap, $headroom) -ForegroundColor Green

    if (-not $Yes) {
        Write-Host "`nPlanned production release summary (Update 1 + Update 2):" -ForegroundColor Yellow
        Write-Host "  - Update 1: 50,000 RUB build solver fix, removed 45,000 RUB floor, animated live SVG logo"
        Write-Host "  - Update 2: Optimal <= 32 GB RAM, Под апгрейд + upgrade plan, SEO Home SSR, Catalog, 2GIS map, 11 PC categories, D1 optimizations"
        if (-not $SkipBackup) { Write-Host "  - Remote backup: backups\konfig-db-<timestamp>.sql" }
        Write-Host "  - Remote D1 migrations: apply 0011/0012 (idempotent)"
        Write-Host "  - Deploy Worker & 37 static assets (incl. static\_snap with updated dnsight.db data)"
        $ans = Read-Host "Proceed with production deploy to Cloudflare? [Y/n]"
        if ($ans -and ($ans.Trim().ToLowerInvariant() -notin @("y", "yes", "д", "да"))) {
            Write-Host "Deploy cancelled by user. Zero remote changes made." -ForegroundColor Yellow
            return
        }
    }

    $backupFile = ""
    if (-not $SkipBackup) {
        Write-Host "`n[3/7] Exporting remote D1 backup (konfig-db)..." -ForegroundColor Yellow
        $backupDir = Join-Path $rootDir "backups"
        New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
        $ts = Get-Date -Format "yyyyMMdd-HHmmss"
        $backupFile = Join-Path $backupDir "konfig-db-$ts.sql"
        $tblSql = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'catalog_fts' AND name NOT LIKE 'catalog_fts_%' AND COALESCE(sql, '') NOT LIKE 'CREATE VIRTUAL TABLE%' ORDER BY name;"
        $tblRes = Invoke-ExternalWithRetry -StepName "wrangler d1 table list" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "execute", "konfig-db", "--remote", "--command", $tblSql, "--json")) -MaxAttempts 6 -SilentOnSuccess
        if ($tblRes.ExitCode -ne 0) {
            if ($tblRes.Output.Count -gt 0) { $tblRes.Output | Out-Host }
            throw "Step failed (wrangler d1 table list) with exit code $($tblRes.ExitCode)"
        }
        $tblJson = ConvertFrom-CliJson $tblRes.Output
        $exportTables = @()
        if ($tblJson) {
            $firstBlock = @($tblJson)[0]
            if ($firstBlock -and $firstBlock.results) {
                foreach ($tr in @($firstBlock.results)) {
                    if ($tr.name) { $exportTables += [string]$tr.name }
                }
            }
        }
        if ($exportTables.Count -eq 0) {
            throw "No non-virtual tables returned from remote konfig-db for backup."
        }
        $exportArgs = @($wranglerNodePrefix + @("d1", "export", "konfig-db", "--remote", "-y", "--output", $backupFile))
        foreach ($tblName in $exportTables) {
            $exportArgs += @("--table", $tblName)
        }
        $expRes = Invoke-ExternalWithRetry -StepName "wrangler d1 export --remote" -Exe $nodeExe -ArgList $exportArgs -MaxAttempts 6
        if ($expRes.ExitCode -ne 0) {
            throw "Step failed (wrangler d1 export --remote) with exit code $($expRes.ExitCode)"
        }
        if (-not (Test-Path $backupFile) -or ((Get-Item $backupFile).Length -le 0)) {
            throw "Backup file missing or empty: $backupFile"
        }
        Write-Host "Backup saved: $backupFile" -ForegroundColor Green
    } else {
        Write-Host "`n[3/7] Remote D1 backup skipped (-SkipBackup)." -ForegroundColor DarkYellow
    }

    Write-Host "`n[4/7] Applying pending remote D1 migrations (idempotent)..." -ForegroundColor Yellow
    $migRes = Invoke-ExternalWithRetry -StepName "wrangler d1 migrations apply --remote" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "migrations", "apply", "konfig-db", "--remote", "-y")) -MaxAttempts 6
    if ($migRes.ExitCode -ne 0) {
        throw "Step failed (wrangler d1 migrations apply --remote) with exit code $($migRes.ExitCode)"
    }

    Write-Host "`n[5/7] Checking optional remote DNS DB refresh (dnsight\dnsight.db)..." -ForegroundColor Yellow
    $safeDnsThreshold = [int64]$D1WriteBudgetCap - 15000
    if ($rowsWritten24h -ge $safeDnsThreshold) {
        Write-Host ("[WARN] Remote D1 rows_written_24h ({0}) is near budget cap ({1}). Skipping remote DNS DB import to protect daily write quota." -f $rowsWritten24h, $D1WriteBudgetCap) -ForegroundColor DarkYellow
        Write-Host "       Note: static\_snap already embeds updated dnsight.db data. To also push DNS deltas into remote D1 after 00:00 UTC, run:" -ForegroundColor DarkGray
        Write-Host "       release-v46.bat -SyncDnsRemote -SkipTests" -ForegroundColor DarkGray
    } else {
        $doSyncDns = $false
        if ($SyncDnsRemote) {
            $doSyncDns = $true
        } elseif (-not $Yes) {
            $ansDns = Read-Host "Push incremental DNS updates from dnsight\dnsight.db into remote D1 now? [y/N]"
            if ($ansDns -and ($ansDns.Trim().ToLowerInvariant() -in @("y", "yes", "д", "да"))) {
                $doSyncDns = $true
            }
        }
        if ($doSyncDns) {
            & $pythonExe scripts\import_dnsight_db.py --apply-remote --max-remote-rows-written $D1WriteBudgetCap | Out-Host
            Assert-LastExit "import_dnsight_db.py --apply-remote"
        } else {
            Write-Host "Remote DNS D1 push skipped (pass -SyncDnsRemote when desired)." -ForegroundColor DarkGray
        }
    }

    Write-Host "`n[6/7] Deploying Worker & Static Assets to Cloudflare..." -ForegroundColor Yellow
    $depRes = Invoke-ExternalWithRetry -StepName "wrangler deploy" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("deploy")) -MaxAttempts 6
        if ($depRes.ExitCode -ne 0) {
            throw "Step failed (wrangler deploy) with exit code $($depRes.ExitCode)"
        }
    } else {
        Import-WindowsSystemProxy
        $env:WRANGLER_SEND_METRICS = "false"
        Write-Host "`n[1/7 - 6/7] Deploy steps skipped (-SmokeOnly); verifying live site..." -ForegroundColor DarkYellow
    }

    Write-Host "`n[7/7] Running post-deploy live smoke checks on $baseUrl..." -ForegroundColor Yellow
    if (-not $SmokeOnly) {
        Start-Sleep -Seconds 2
    }

    # 7a. /api/health
    $healthResp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/health"
    $health = $healthResp.Content | ConvertFrom-Json
    if (-not $health -or ($health.ok -ne $true)) {
        throw "/api/health returned ok != true"
    }
    if ([string]$health.version -ne "4.6.0") {
        throw "/api/health expected version=4.6.0, got $($health.version)"
    }
    if ([int]$health.schema_version -lt 12) {
        throw "/api/health expected schema_version >= 12, got $($health.schema_version)"
    }
    $itemsCount = if ($null -ne $health.total_in_stock) { $health.total_in_stock } else { $health.total_models }
    Write-Host ("  OK /api/health: version={0}, schema={1}, origin={2}, items={3}" -f `
        $health.version, $health.schema_version, $health.data_origin, $itemsCount) -ForegroundColor Green

    # 7b. GET / SSR + CSP check
    $rootResp = Invoke-HttpTextWithRetry -Url "$baseUrl/"
    if ($rootResp.StatusCode -ne 200) {
        throw "GET / returned status $($rootResp.StatusCode)"
    }
    if ($rootResp.Content -notmatch 'id="ssr-boot-meta"' -or $rootResp.Content -notmatch 'id="view-home"') {
        throw "GET / missing SSR home markers (ssr-boot-meta or view-home)"
    }
    if ($rootResp.Content -match '<!--SSR_') {
        throw "GET / still contains unreplaced <!--SSR_ placeholder"
    }
    $csp = [string]$rootResp.Headers["Content-Security-Policy"]
    if ($csp -notmatch 'maps\.2gis\.com') {
        throw "GET / Content-Security-Policy missing maps.2gis.com"
    }
    Write-Host "  OK GET /: SSR home markup injected cleanly, 2GIS CSP verified" -ForegroundColor Green

    # 7c. /api/meta category prune check
    $metaResp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/meta?city=kamensk"
    $metaJson = $metaResp.Content | ConvertFrom-Json
    if (-not $metaJson -or ($metaJson.ok -ne $true)) {
        throw "/api/meta returned ok != true"
    }
    $removedCats = @("smartphone", "tv", "tablet", "headset", "keyboard", "mouse", "webcam", "microphone")
    foreach ($rc in $removedCats) {
        if ($metaJson.counts.PSObject.Properties.Name -contains $rc) {
            throw "/api/meta still returned removed category: $rc"
        }
    }
    Write-Host ("  OK /api/meta: {0} categories active, 0 pruned categories" -f @($metaJson.counts.PSObject.Properties).Count) -ForegroundColor Green

    # 7d. Update 1 smoke checks: Office 50k build, Gaming 50k min_feasible re-solve, and no 45k floor on 25k Office
    $rec50OffPayload = @{
        budget  = 50000
        profile = "office"
        city    = "moscow"
    } | ConvertTo-Json -Compress
    $rec50OffResp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/recommend" -Method "POST" -JsonBody $rec50OffPayload
    $rec50Off = $rec50OffResp.Content | ConvertFrom-Json
    if (-not $rec50Off -or ($rec50Off.ok -ne $true) -or ([int]$rec50Off.builds.value.total_price -gt 50000)) {
        throw "Update 1 smoke check (Office 50,000 RUB) failed: $($rec50Off.error)"
    }
    Write-Host ("  OK POST /api/recommend (50k office): Optimal={0} RUB" -f $rec50Off.builds.value.total_price) -ForegroundColor Green

    $rec50Payload = @{
        budget  = 50000
        profile = "gaming"
        city    = "moscow"
    } | ConvertTo-Json -Compress
    $rec50Resp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/recommend" -Method "POST" -JsonBody $rec50Payload
    $rec50 = $rec50Resp.Content | ConvertFrom-Json
    if ($rec50 -and ($rec50.ok -eq $true)) {
        Write-Host ("  OK POST /api/recommend (50k gaming): Optimal={0} RUB" -f $rec50.builds.value.total_price) -ForegroundColor Green
    } elseif ($rec50 -and $rec50.meta -and ([int]$rec50.meta.min_feasible_budget -gt 50000)) {
        $minBud = [int]$rec50.meta.min_feasible_budget
        $recMinPayload = @{
            budget  = $minBud
            profile = "gaming"
            city    = "moscow"
        } | ConvertTo-Json -Compress
        $recMinResp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/recommend" -Method "POST" -JsonBody $recMinPayload
        $recMin = $recMinResp.Content | ConvertFrom-Json
        if (-not $recMin -or ($recMin.ok -ne $true) -or ([int]$recMin.builds.value.total_price -gt $minBud)) {
            throw "Update 1 smoke check (Gaming min_feasible=$minBud RUB) failed: $($recMin.error)"
        }
        Write-Host ("  OK POST /api/recommend (50k gaming): min_feasible={0} RUB (build={1} RUB)" -f `
            $minBud, $recMin.builds.value.total_price) -ForegroundColor Green
    } else {
        throw "Update 1 smoke check (Gaming 50,000 RUB) returned unexpected response: $($rec50.error)"
    }

    $rec25OffPayload = @{
        budget  = 25000
        profile = "office"
        city    = "moscow"
    } | ConvertTo-Json -Compress
    $rec25OffResp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/recommend" -Method "POST" -JsonBody $rec25OffPayload
    $rec25Off = $rec25OffResp.Content | ConvertFrom-Json
    if (-not $rec25Off -or ((-not $rec25Off.ok) -and (-not ($rec25Off.meta -and [int]$rec25Off.meta.min_feasible_budget -gt 25000)))) {
        throw "Update 1 smoke check (25k budget without 45k floor) failed: $($rec25Off.error)"
    }
    Write-Host "  OK POST /api/recommend (25k no 45k floor): verified" -ForegroundColor Green

    # 7e. Update 2 smoke check: Gaming 160,000 RUB Optimal <= 32 GB & Под апгрейд + plan
    $rec160Payload = @{
        budget     = 160000
        profile    = "gaming"
        resolution = "1440p"
        city       = "kamensk"
    } | ConvertTo-Json -Compress
    $rec160Resp = Invoke-HttpTextWithRetry -Url "$baseUrl/api/recommend" -Method "POST" -JsonBody $rec160Payload
    $rec160 = $rec160Resp.Content | ConvertFrom-Json
    if (-not $rec160 -or ($rec160.ok -ne $true)) {
        throw "Update 2 smoke check (Gaming 160,000 RUB) failed: $($rec160.error)"
    }
    $optRamGb = [int]$rec160.builds.value.parts.ram.specs.gb
    if ($optRamGb -gt 32) {
        throw "Update 2 smoke check failed: Gaming 160k Optimal RAM is $optRamGb GB (> 32 GB)"
    }
    $upgMode = $rec160.builds.quiet_upgrade
    if ([string]$upgMode.mode_title -ne "Под апгрейд") {
        throw "Update 2 smoke check failed: mode_title expected 'Под апгрейд', got '$($upgMode.mode_title)'"
    }
    if (@($upgMode.upgrade_plan.steps).Count -le 0) {
        throw "Update 2 smoke check failed: upgrade_plan.steps is empty"
    }
    Write-Host ("  OK POST /api/recommend (160k gaming 1440p kamensk): Optimal RAM={0} GB, Под апгрейд steps={1}" -f `
        $optRamGb, @($upgMode.upgrade_plan.steps).Count) -ForegroundColor Green

    # Final D1 info
    $postInfoRes = Invoke-ExternalWithRetry -StepName "wrangler d1 info (post)" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "info", "konfig-db", "--json")) -MaxAttempts 6 -SilentOnSuccess
    if ($postInfoRes.ExitCode -eq 0) {
        $postJson = ConvertFrom-CliJson $postInfoRes.Output
        if ($postJson) {
            Write-Host ("Post-deploy D1 telemetry: size={0} bytes, rows_read_24h={1}, rows_written_24h={2}" -f `
                $postJson.database_size, $postJson.rows_read_24h, $postJson.rows_written_24h) -ForegroundColor Cyan
        }
    }

    Write-Host "`nDONE! Both updates deployed and verified on $baseUrl" -ForegroundColor Green
    if ($backupFile) {
        Write-Host "Backup: $backupFile" -ForegroundColor Cyan
    }
} catch {
    Write-Host "ERROR: $_" -ForegroundColor Red
    $scriptExitCode = 1
} finally {
    if ($null -ne $origSendMetrics) { $env:WRANGLER_SEND_METRICS = $origSendMetrics } else { Remove-Item Env:WRANGLER_SEND_METRICS -ErrorAction SilentlyContinue }
    if ($null -ne $origAccountId) { $env:CLOUDFLARE_ACCOUNT_ID = $origAccountId } else { Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue }
    Pop-Location
    if (-not $NoPause) {
        try { Read-Host "Press Enter to close" | Out-Null } catch {}
    }
}
exit $scriptExitCode

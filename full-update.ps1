param(
    [switch]$DryRun,
    [switch]$Yes,
    [switch]$NoPause,
    [switch]$SkipBackup,
    [switch]$SkipRepair,
    [switch]$RebuildSnapshot,
    [switch]$SkipTypecheck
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

$scriptExitCode = 0
$origSendMetrics = $env:WRANGLER_SEND_METRICS
$origAccountId = $env:CLOUDFLARE_ACCOUNT_ID
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
Push-Location $scriptDir
try {
    Write-Host "=== KONFIG v4.5 - Full Release & Remote D1 Update ===" -ForegroundColor Cyan

    $nodeCmd = Get-Command node -ErrorAction Stop
    $nodeExe = $nodeCmd.Source
    $pythonCmd = Get-Command python -ErrorAction Stop
    $pythonExe = $pythonCmd.Source
    $wranglerJs = Join-Path $scriptDir "node_modules\wrangler\bin\wrangler.js"
    $retryPreload = Join-Path $scriptDir "scripts\cf-fetch-retry.cjs"
    $wranglerNodePrefix = if (Test-Path $retryPreload) { @("--require", $retryPreload, $wranglerJs) } else { @($wranglerJs) }

    if (-not (Test-Path $wranglerJs)) {
        Write-Host "[0/8] Installing npm dependencies (npm ci)..." -ForegroundColor Yellow
        & npm.cmd ci | Out-Host
        Assert-LastExit "npm ci"
    } else {
        Write-Host "[0/8] Toolchain ready (node, python, wrangler)." -ForegroundColor DarkGray
    }

    Write-Host "`n[1/8] Running local pre-release verification gates..." -ForegroundColor Yellow
    if ($RebuildSnapshot) {
        Write-Host "Rebuilding static snapshot shards..." -ForegroundColor DarkCyan
        & npm.cmd run snapshot:build | Out-Host
        Assert-LastExit "npm run snapshot:build"
    }

    Get-ChildItem -Path (Join-Path $scriptDir "static") -Filter "*.js" | ForEach-Object {
        & $nodeExe --check $_.FullName | Out-Host
        Assert-LastExit "node --check $($_.Name)"
    }
    if (-not $SkipTypecheck) {
        & npm.cmd run typecheck | Out-Host
        Assert-LastExit "npm run typecheck"
    }
    & npm.cmd test | Out-Host
    Assert-LastExit "npm test"

    & $pythonExe -B -m unittest discover -s tests -v | Out-Host
    Assert-LastExit "python unittest"

    & $pythonExe scripts/verify_fresh_db.py | Out-Host
    Assert-LastExit "verify_fresh_db.py"

    & $nodeExe $wranglerJs deploy --dry-run | Out-Host
    Assert-LastExit "wrangler deploy --dry-run"

    if ($DryRun) {
        Write-Host "`n[DRY-RUN] All local verification & bundle gates PASSED. Remote update skipped." -ForegroundColor Green
    } else {
        $proceedRemote = $true
        if (-not $Yes) {
            Write-Host "`nPlanned remote Cloudflare actions:" -ForegroundColor Yellow
            Write-Host "  1. Check Wrangler login (whoami / login)"
            if (-not $SkipBackup) { Write-Host "  2. Export remote D1 backup to backups\" }
            Write-Host "  3. Reconcile D1 migrations & apply pending migrations (0009, 0010, ...)"
            if (-not $SkipRepair) { Write-Host "  4. Audit remote D1 & apply surgical K01/K07/dot repair if needed" }
            Write-Host "  5. Deploy Worker & static assets to Cloudflare"
            Write-Host "  6. Verify /api/health and print wrangler d1 info"
            $ans = Read-Host "Proceed with remote update? [Y/n]"
            if ($ans -and ($ans.Trim().ToLowerInvariant() -notin @("y", "yes", "д", "да"))) {
                $proceedRemote = $false
                Write-Host "Remote update cancelled by user. Zero remote changes made." -ForegroundColor Yellow
            }
        }

        if ($proceedRemote) {
            Import-WindowsSystemProxy
            $env:WRANGLER_SEND_METRICS = "false"

            Write-Host "`n[2/8] Checking Cloudflare authentication..." -ForegroundColor Yellow
            $whoRes = Invoke-ExternalWithRetry -StepName "wrangler whoami" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("whoami", "--json")) -MaxAttempts 6 -SilentOnSuccess
            $whoText = ($whoRes.Output -join "`n")
            $isLoggedIn = $false
            $whoJson = if ($whoRes.ExitCode -eq 0) { ConvertFrom-CliJson $whoRes.Output } else { $null }
            if ($whoJson -and ($whoJson.loggedIn -ne $false)) {
                $isLoggedIn = $true
            }
            $needsLogin = (-not $isLoggedIn) -and (
                $whoText -match "not authenticated|logged in|oauth|wrangler login" -or
                ($whoJson -and $whoJson.loggedIn -eq $false)
            )
            if ($whoRes.ExitCode -ne 0 -and -not $needsLogin) {
                if (Test-TransientNetworkError $whoText) {
                    throw "Step failed (wrangler whoami) after 6 network retries. Check VPN / internet connection to api.cloudflare.com."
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
                Write-Host ("Cloudflare authenticated; cached CLOUDFLARE_ACCOUNT_ID={0}" -f $env:CLOUDFLARE_ACCOUNT_ID) -ForegroundColor Green
            } else {
                Write-Host "Cloudflare authentication verified." -ForegroundColor Green
            }

            $dbCheck = Invoke-ExternalWithRetry -StepName "wrangler d1 info (preflight)" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "info", "konfig-db", "--json")) -MaxAttempts 6 -SilentOnSuccess
            if ($dbCheck.ExitCode -ne 0) {
                $dbCheckText = ($dbCheck.Output -join "`n")
                if ($dbCheckText -match "7404|could not be found") {
                    $whoEmail = if ($whoJson -and $whoJson.email) { [string]$whoJson.email } else { "unknown" }
                    $curAcc = if ($env:CLOUDFLARE_ACCOUNT_ID) { $env:CLOUDFLARE_ACCOUNT_ID } else { "unknown" }
                    Write-Host ("WARNING: Remote D1 database konfig-db (b0296dc9-5d90-4666-8374-b887fa7fec46) was not found in Cloudflare account {0} ({1})." -f $curAcc, $whoEmail) -ForegroundColor Yellow
                    Write-Host "Expected the otahaku082 Cloudflare account that owns konfig-search.otahaku082.workers.dev." -ForegroundColor Yellow
                    $switchAcc = $false
                    if (-not $Yes) {
                        $ansSwitch = Read-Host "Switch Cloudflare account now (wrangler logout + login)? [Y/n]"
                        if (-not $ansSwitch -or ($ansSwitch.Trim().ToLowerInvariant() -in @("y", "yes", "д", "да"))) {
                            $switchAcc = $true
                        }
                    }
                    if (-not $switchAcc) {
                        throw "Wrong Cloudflare account ($whoEmail / $curAcc). Sign into the otahaku082 account via 'npx wrangler logout' and 'npx wrangler login' (or set CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID)."
                    }
                    $logoutArgs = @($wranglerNodePrefix + @("logout"))
                    & $nodeExe @logoutArgs | Out-Host
                    Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue
                    $loginArgs = @($wranglerNodePrefix + @("login"))
                    & $nodeExe @loginArgs | Out-Host
                    Assert-LastExit "wrangler login"
                    $whoRes2 = Invoke-ExternalWithRetry -StepName "wrangler whoami" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("whoami", "--json")) -MaxAttempts 6 -SilentOnSuccess
                    if ($whoRes2.ExitCode -ne 0) {
                        throw "Step failed (wrangler whoami after account switch) with exit code $($whoRes2.ExitCode)"
                    }
                    $whoJson2 = ConvertFrom-CliJson $whoRes2.Output
                    if ($whoJson2 -and $whoJson2.accounts -and $whoJson2.accounts.Count -gt 0 -and $whoJson2.accounts[0].id) {
                        $env:CLOUDFLARE_ACCOUNT_ID = [string]$whoJson2.accounts[0].id
                        Write-Host ("Switched Cloudflare account; cached CLOUDFLARE_ACCOUNT_ID={0}" -f $env:CLOUDFLARE_ACCOUNT_ID) -ForegroundColor Green
                    }
                    $dbCheck2 = Invoke-ExternalWithRetry -StepName "wrangler d1 info (preflight)" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "info", "konfig-db", "--json")) -MaxAttempts 6 -SilentOnSuccess
                    if ($dbCheck2.ExitCode -ne 0) {
                        if ($dbCheck2.Output.Count -gt 0) { $dbCheck2.Output | Out-Host }
                        throw "Remote D1 database konfig-db is still not accessible in the selected account (exit code $($dbCheck2.ExitCode))."
                    }
                } else {
                    if ($dbCheck.Output.Count -gt 0) { $dbCheck.Output | Out-Host }
                    throw "Step failed (wrangler d1 info preflight) with exit code $($dbCheck.ExitCode)"
                }
            }
            Write-Host "Verified access to remote D1 database konfig-db." -ForegroundColor Green

            $backupFile = ""
            if (-not $SkipBackup) {
                Write-Host "`n[3/8] Exporting remote D1 backup (konfig-db)..." -ForegroundColor Yellow
                $backupDir = Join-Path $scriptDir "backups"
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
                Write-Host ("Exporting {0} non-virtual tables (excluding FTS5 catalog_fts, which rebuilds from catalog_items)..." -f $exportTables.Count) -ForegroundColor DarkGray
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
                Write-Host "`n[3/8] Remote D1 backup skipped (-SkipBackup)." -ForegroundColor DarkYellow
            }

            Write-Host "`n[4/8] Reconciling remote D1 migrations..." -ForegroundColor Yellow
            & $pythonExe scripts/reconcile_d1_migrations.py --remote | Out-Host
            Assert-LastExit "reconcile_d1_migrations.py --remote (dry-run)"
            try {
                $env:KONFIG_CONFIRM_REMOTE_MIGRATE = "1"
                & $pythonExe scripts/reconcile_d1_migrations.py --remote --apply | Out-Host
                Assert-LastExit "reconcile_d1_migrations.py --remote --apply"
            } finally {
                Remove-Item Env:KONFIG_CONFIRM_REMOTE_MIGRATE -ErrorAction SilentlyContinue
            }

            if (-not $SkipRepair) {
                Write-Host "`n[5/8] Auditing remote D1 integrity..." -ForegroundColor Yellow
                $auditLines = & $pythonExe scripts/verify_d1_integrity.py --remote
                $auditExit = $LASTEXITCODE
                if ($auditLines) { $auditLines | Out-Host }
                if ($auditExit -ne 0) {
                    $parsedAudit = $null
                    try { $parsedAudit = ($auditLines -join "`n") | ConvertFrom-Json } catch {}
                    if (-not $parsedAudit -or -not $parsedAudit.audit) {
                        throw "verify_d1_integrity.py --remote failed before completing audit (exit code $auditExit)"
                    }
                    Write-Host "Defects found in remote D1; running quota-guarded surgical repair..." -ForegroundColor Yellow
                    try {
                        $env:KONFIG_CONFIRM_REMOTE_REPAIR = "1"
                        & $pythonExe scripts/verify_d1_integrity.py --remote --repair | Out-Host
                        Assert-LastExit "verify_d1_integrity.py --remote --repair"
                    } finally {
                        Remove-Item Env:KONFIG_CONFIRM_REMOTE_REPAIR -ErrorAction SilentlyContinue
                    }
                } else {
                    Write-Host "Remote D1 integrity audit passed (0 issues)." -ForegroundColor Green
                }
            } else {
                Write-Host "`n[5/8] Remote D1 integrity repair skipped (-SkipRepair)." -ForegroundColor DarkYellow
            }

            Write-Host "`n[6/8] Deploying Worker & Static Assets to Cloudflare..." -ForegroundColor Yellow
            $depRes = Invoke-ExternalWithRetry -StepName "wrangler deploy" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("deploy")) -MaxAttempts 6
            if ($depRes.ExitCode -ne 0) {
                throw "Step failed (wrangler deploy) with exit code $($depRes.ExitCode)"
            }

            Write-Host "`n[7/8] Verifying live deployment (/api/health & d1 info)..." -ForegroundColor Yellow
            Start-Sleep -Seconds 2
            try {
                [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            } catch {}
            $health = $null
            $lastHealthErr = $null
            for ($hAttempt = 1; $hAttempt -le 10; $hAttempt++) {
                try {
                    $health = Invoke-RestMethod -Uri "https://konfig-search.otahaku082.workers.dev/api/health" -TimeoutSec 20
                    if ($health -and ($health.ok -eq $true)) { break }
                } catch {
                    $lastHealthErr = $_
                    if ($hAttempt -lt 10) {
                        $hDelay = [Math]::Min($hAttempt, 3)
                        Write-Host ("Transient /api/health error ({0}/10); retrying in {1}s..." -f $hAttempt, $hDelay) -ForegroundColor DarkYellow
                        Start-Sleep -Seconds $hDelay
                    }
                }
            }
            if (-not $health -or ($health.ok -ne $true)) {
                if ($lastHealthErr) { throw $lastHealthErr }
                throw "Live /api/health returned unexpected response."
            }
            Write-Host ("Health OK: version={0}, schema_version={1}, data_origin={2}, degraded_mode={3}, total_items={4}" -f `
                $health.version, $health.schema_version, $health.data_origin, $health.degraded_mode, $health.total_items) -ForegroundColor Green
            $infoRes = Invoke-ExternalWithRetry -StepName "wrangler d1 info" -Exe $nodeExe -ArgList @($wranglerNodePrefix + @("d1", "info", "konfig-db", "--json")) -MaxAttempts 6
            if ($infoRes.ExitCode -ne 0) {
                throw "Step failed (wrangler d1 info) with exit code $($infoRes.ExitCode)"
            }

            Write-Host "`n[8/8] DONE! Full KONFIG v4.5 update completed." -ForegroundColor Green
            if ($backupFile) {
                Write-Host "Backup: $backupFile" -ForegroundColor Cyan
            }
            Write-Host "App:    https://konfig-search.otahaku082.workers.dev" -ForegroundColor Cyan
            Write-Host "Health: https://konfig-search.otahaku082.workers.dev/api/health" -ForegroundColor Cyan
        }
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

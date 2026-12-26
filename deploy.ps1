param(
    [switch]$DryRun,
    [switch]$SkipTypecheck,
    [switch]$RunMigrations,
    [switch]$NoPause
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

$scriptExitCode = 0
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
Push-Location $scriptDir
try {
    Write-Host "=== KONFIG v4.5 — Pre-Release Verification & Cloudflare Workers Deploy ===" -ForegroundColor Cyan
    if (-not $DryRun) {
        Import-WindowsSystemProxy
    }

    $nodeCmd = Get-Command node -ErrorAction Stop
    $nodeExe = $nodeCmd.Source
    $wranglerJs = Join-Path $scriptDir "node_modules\wrangler\bin\wrangler.js"
    $retryPreload = Join-Path $scriptDir "scripts\cf-fetch-retry.cjs"
    $wranglerNodePrefix = if (Test-Path $retryPreload) { @("--require", $retryPreload, $wranglerJs) } else { @($wranglerJs) }
    if (-not (Test-Path $wranglerJs)) {
        Write-Host "[0/5] Installing npm dependencies (npm ci)..." -ForegroundColor Yellow
        & npm.cmd ci | Out-Host
        Assert-LastExit "npm ci"
    }

    Write-Host "`n[1/5] Static JS syntax, TypeScript typecheck & Vitest..." -ForegroundColor Yellow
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

    Write-Host "`n[2/5] Python unit tests & fresh SQLite migration bootstrap check..." -ForegroundColor Yellow
    & python -B -m unittest discover -s tests -v | Out-Host
    Assert-LastExit "python unittest"
    & python scripts/verify_fresh_db.py | Out-Host
    Assert-LastExit "verify_fresh_db.py"

    Write-Host "`n[3/5] Wrangler bundle dry-run..." -ForegroundColor Yellow
    & $nodeExe $wranglerJs deploy --dry-run | Out-Host
    Assert-LastExit "wrangler deploy --dry-run"

    if ($DryRun) {
        Write-Host "`n[DRY-RUN] All verification & bundle gates PASSED. Remote deploy skipped." -ForegroundColor Green
    } else {
        Write-Host "`n[4/5] Checking Cloudflare authentication..." -ForegroundColor Yellow
        $wWho = @($wranglerNodePrefix + @("whoami"))
        & $nodeExe @wWho | Out-Host
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Not authenticated. Running wrangler login..." -ForegroundColor Magenta
            $wLogin = @($wranglerNodePrefix + @("login"))
            & $nodeExe @wLogin | Out-Host
            Assert-LastExit "wrangler login"
        }

        if ($RunMigrations) {
            Write-Host "`n[4b/5] Applying remote D1 migrations (konfig-db)..." -ForegroundColor Yellow
            $wMig = @($wranglerNodePrefix + @("d1", "migrations", "apply", "konfig-db", "--remote", "-y"))
            & $nodeExe @wMig | Out-Host
            Assert-LastExit "wrangler d1 migrations apply --remote"
        }

        Write-Host "`n[5/5] Deploying Worker & Static Assets to Cloudflare..." -ForegroundColor Yellow
        $wDep = @($wranglerNodePrefix + @("deploy"))
        & $nodeExe @wDep | Out-Host
        Assert-LastExit "wrangler deploy"

        Write-Host "`nDONE! KONFIG v4.5 is live:" -ForegroundColor Green
        Write-Host "App:    https://konfig-search.otahaku082.workers.dev" -ForegroundColor Cyan
        Write-Host "Health: https://konfig-search.otahaku082.workers.dev/api/health" -ForegroundColor Cyan
    }
} catch {
    Write-Host "ERROR: $_" -ForegroundColor Red
    $scriptExitCode = 1
} finally {
    Pop-Location
    if (-not $NoPause) {
        try { Read-Host "Press Enter to close" | Out-Null } catch {}
    }
}
exit $scriptExitCode

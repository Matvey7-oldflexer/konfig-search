param(
    [switch]$SkipTypecheck,
    [switch]$RunMigrations,
    [switch]$RefreshCatalog,
    [switch]$NoPause
)

$ErrorActionPreference = "Continue"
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

$scriptExitCode = 0
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
Push-Location $scriptDir
try {
    do {
        Write-Host "=== KONFIG — Cloudflare Workers + D1 + Assets Deploy ===" -ForegroundColor Cyan
        Import-WindowsSystemProxy

        $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
        if (-not $nodeCmd) {
            Write-Host "ERROR: Node.js not found." -ForegroundColor Red
            $scriptExitCode = 1; break
        }
        $nodeExe = $nodeCmd.Source
        $wranglerJs = Join-Path $scriptDir "node_modules\wrangler\bin\wrangler.js"
        if (-not (Test-Path $wranglerJs)) {
            Write-Host "[0/4] Installing dependencies..." -ForegroundColor Yellow
            & npm.cmd install | Out-Host
            if ($LASTEXITCODE -ne 0) { $scriptExitCode = 1; break }
        }

        Write-Host "`n[1/4] Checking Cloudflare authentication..." -ForegroundColor Yellow
        & $nodeExe $wranglerJs whoami | Out-Host
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Not authenticated. Running wrangler login..." -ForegroundColor Magenta
            & $nodeExe $wranglerJs login | Out-Host
            if ($LASTEXITCODE -ne 0) { $scriptExitCode = 1; break }
        }

        if ($RefreshCatalog) {
            Write-Host "`n[Extra] Refreshing live catalog & D1 seed..." -ForegroundColor Yellow
            & python scripts/build_live_catalog.py | Out-Host
            & python scripts/generate_d1_seed.py | Out-Host
            $RunMigrations = $true
        }

        if (-not $SkipTypecheck) {
            Write-Host "`n[2/4] Running TypeScript check & tests..." -ForegroundColor Yellow
            & npm.cmd run typecheck | Out-Host
            if ($LASTEXITCODE -ne 0) { $scriptExitCode = 1; break }
        }

        if ($RunMigrations) {
            Write-Host "`n[Extra] Applying remote D1 migrations (konfig-db)..." -ForegroundColor Yellow
            & $nodeExe $wranglerJs d1 migrations apply konfig-db --remote -y | Out-Host
            if ($LASTEXITCODE -ne 0) { $scriptExitCode = 1; break }
        }

        Write-Host "`n[3/4] Deploying Worker & Static Assets to Cloudflare..." -ForegroundColor Yellow
        & $nodeExe $wranglerJs deploy | Out-Host
        if ($LASTEXITCODE -ne 0) { $scriptExitCode = 1; break }

        Write-Host "`n[4/4] DONE! KONFIG is live:" -ForegroundColor Green
        Write-Host "App:    https://konfig-search.otahaku082.workers.dev" -ForegroundColor Cyan
        Write-Host "Health: https://konfig-search.otahaku082.workers.dev/api/health" -ForegroundColor Cyan
    } while ($false)
} finally {
    Pop-Location
    if (-not $NoPause) {
        try { Read-Host "Press Enter to close" | Out-Null } catch {}
    }
}
exit $scriptExitCode

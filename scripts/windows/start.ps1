# Start Vessel Tracking on plain Windows: SQLite + in-memory store, one process, no login.
# Needs uv (Python is fetched by uv) and, to build the web app the first time, Node.js.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Host 'uv is not installed. Install it with:'
    Write-Host '  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'
    Write-Host 'then open a new window and run start.cmd again.'
    exit 1
}

uv sync --all-packages --locked
if ($LASTEXITCODE -ne 0) { exit 1 }

# Build the web app when it is missing or older than its sources.
$index = 'apps\web\dist\index.html'
$stale = -not (Test-Path $index)
if (-not $stale) {
    $built = (Get-Item $index).LastWriteTime
    $newest = Get-ChildItem apps\web\src, apps\web\index.html, apps\web\package.json -Recurse -File |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $stale = $newest.LastWriteTime -gt $built
}
if ($stale) {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Host 'Node.js is needed once to build the web app. Install the LTS from https://nodejs.org, then run start.cmd again.'
        exit 1
    }
    corepack pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { exit 1 }
    corepack pnpm --filter '@vtc/web' build
    if ($LASTEXITCODE -ne 0) { exit 1 }
}

# vtc-local writes .env.local (random secrets, never printed) on the first run.
uv run --all-packages vtc-local

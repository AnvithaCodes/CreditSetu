param(
    [ValidateRange(1024, 65535)][int]$Port = 8029,
    [string]$Database = "outputs/creditsetu-unified.sqlite3"
)
$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "..")
$previousDatabaseUrl = $env:DATABASE_URL
try {
    $resolved = (Resolve-Path -LiteralPath $Database).Path.Replace('\', '/')
    $env:DATABASE_URL = "sqlite:///$resolved"
    if (-not (Test-Path -LiteralPath frontend/dist/index.html)) {
        throw "Build the frontend with npm run build in the frontend directory."
    }
    & .venv/Scripts/python.exe -m uvicorn src.api.main:app --host 127.0.0.1 --port $Port
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    $env:DATABASE_URL = $previousDatabaseUrl
    Pop-Location
}

# Start CreditSetu with the full SHOWCASE data set, for a mentor walk-through or a recorded demo.
#
#   powershell -ExecutionPolicy Bypass -File scripts\run_showcase.ps1            # fresh data, port 8029
#   powershell -ExecutionPolicy Bypass -File scripts\run_showcase.ps1 -KeepData  # reuse the last data set
#
# What it does:
#   1. builds a fresh SQLite database in outputs\creditsetu-showcase.sqlite3 (your other databases
#      are not touched): the 12-applicant demo, the Platform workspace, the staff bindings, then
#      scripts\seed_showcase.py (280 scored applicants over 13 weeks, officer work, 12 enterprises
#      with a year of books, assessments, plans, grievances and review workflows at every stage);
#   2. starts the server with writes ON and the live simulator ON (LIVE_SIM=1), so the officer's
#      Simulation switch, overrides, consent switches, grievances and workflows all work.
#
# Sign in from the landing page with "Try the demo" (Asha, Rohan, Dr. Meera) or the staff tiles
# (Admin AD-100, Supervisor SP-101, Compliance CM-102). Every record is synthetic.
param(
    [ValidateRange(1024, 65535)][int]$Port = 8029,
    [switch]$KeepData
)
$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "..")
$saved = @{}
$vars = @{
    DATABASE_URL        = ""
    DEMO_MODE           = "1"      # demo sign-in tiles
    READ_ONLY           = "0"      # a local walk-through may write (overrides, consent, workflows)
    LIVE_SIM            = "1"      # the officer's Simulation switch
    RATE_LIMIT_PER_MIN  = "0"
    DEMO_STAFF_PASSWORD = "Demo-staff-pass-1"
    PYTHONIOENCODING    = "utf-8"
}
try {
    if (-not (Test-Path -LiteralPath frontend/dist/index.html)) {
        throw "Build the frontend first: cd frontend; npm ci; npm run build"
    }
    New-Item -ItemType Directory -Force outputs | Out-Null
    $db = Join-Path (Get-Location) "outputs/creditsetu-showcase.sqlite3"
    $vars.DATABASE_URL = "sqlite:///" + $db.Replace('\', '/')
    foreach ($k in $vars.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $vars[$k]) }
    # The project's virtual environment if there is one, else $env:PYTHON, else python on PATH.
    $py = if (Test-Path -LiteralPath ".venv/Scripts/python.exe") { ".venv/Scripts/python.exe" }
          elseif ($saved.ContainsKey("PYTHON") -and $saved["PYTHON"]) { $saved["PYTHON"] }
          elseif ($env:PYTHON) { $env:PYTHON } else { "python" }

    if (-not $KeepData -or -not (Test-Path -LiteralPath $db)) {
        if (Test-Path -LiteralPath $db) { Remove-Item -LiteralPath $db -Confirm:$false }
        Write-Host "Seeding the showcase data set (about two minutes)..."
        $env:CREDITSETU_WARM_LEGAL = "0"
        # Windows PowerShell turns any stderr line from a native program (a Python warning) into
        # an error; judge each step by its exit code instead.
        $ErrorActionPreference = "Continue"
        & $py scripts/seed_demo.py --reset 2>$null | Out-Null;          if ($LASTEXITCODE -ne 0) { throw "seed_demo failed" }
        & $py scripts/seed_platform_demo.py --reset 2>$null | Out-Null; if ($LASTEXITCODE -ne 0) { throw "seed_platform_demo failed" }
        & $py scripts/bind_unified_demo.py 2>$null | Out-Null;          if ($LASTEXITCODE -ne 0) { throw "bind_unified_demo failed" }
        & $py scripts/seed_showcase.py --report outputs/showcase-report.json 2>$null | Select-String -Pattern '^(FAIL|  "(checks|passed|failed)")'
        if ($LASTEXITCODE -ne 0) { throw "seed_showcase reported failing features: see outputs/showcase-report.json" }
        Write-Host "All showcase feature checks passed (details: outputs/showcase-report.json)."
        $ErrorActionPreference = "Stop"
        Remove-Item Env:CREDITSETU_WARM_LEGAL
    }
    Write-Host ""
    Write-Host "CreditSetu showcase: http://127.0.0.1:$Port   (Ctrl+C to stop)"
    $ErrorActionPreference = "Continue"   # uvicorn logs to stderr
    & $py -m uvicorn src.api.main:app --host 127.0.0.1 --port $Port
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
    Pop-Location
}

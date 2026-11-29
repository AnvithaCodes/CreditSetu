<#
.SYNOPSIS
  Build a slim source zip of CreditSetu with `git archive`: tracked files only.

.DESCRIPTION
  No node_modules, .venv, databases, logs, screenshots or build output (none of them are
  tracked), and none of the paths marked export-ignore in .gitattributes (the visual test
  baselines). Works whether the project is the git root or a folder inside it. The zip is
  built from a commit, so uncommitted changes are NOT included (a warning says so).

.EXAMPLE
  .\scripts\make_slim_zip.ps1
  # HEAD -> creditsetu-slim-<sha>.zip next to the project

.EXAMPLE
  .\scripts\make_slim_zip.ps1 -Ref main -Out C:\share\creditsetu.zip
#>
param(
  [string]$Ref = "HEAD",
  [string]$Out = ""
)
$ErrorActionPreference = "Stop"

$project = Split-Path -Parent $PSScriptRoot
Push-Location $project
try {
  git rev-parse --show-toplevel | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Not a git repository: $project" }
  $sha = (git rev-parse --short $Ref).Trim()
  if ($LASTEXITCODE -ne 0) { throw "Unknown ref: $Ref" }

  if (-not $Out) { $Out = Join-Path $project "creditsetu-slim-$sha.zip" }
  if (git status --porcelain -- .) {
    Write-Warning "Uncommitted changes are not in the zip: it is built from $Ref ($sha)."
  }

  # Run from the project folder, git archive takes just this folder (paths relative to it),
  # whether the project is the repository root or a folder inside it.
  git archive --format=zip --prefix="creditsetu/" --output="$Out" $Ref
  if ($LASTEXITCODE -ne 0) { throw "git archive failed" }

  $zip = Get-Item $Out
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead($zip.FullName)
  try { $files = ($archive.Entries | Where-Object { $_.Name }).Count } finally { $archive.Dispose() }
  "{0}  {1:N1} MB  {2} files  ({3} @ {4})" -f $zip.FullName, ($zip.Length / 1MB), $files, $Ref, $sha
}
finally {
  Pop-Location
}

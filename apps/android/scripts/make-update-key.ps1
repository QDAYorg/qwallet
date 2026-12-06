# Creates the key that signs app updates (Ed25519) next to the APK signing key:
#   %USERPROFILE%\.qday-wallet\update-key.json
# and puts its public half into apps\android\update.config.json, so the next build trusts only updates signed
# with it. Run once, from the repo root:
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\make-update-key.ps1
# Back up update-key.json together with the rest of the folder. Without it no new update can be published
# for installed copies; with it in someone else's hands they still also need the APK signing key.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.qday-wallet'
$config = Join-Path $PSScriptRoot '..\update.config.json'
if (-not (Test-Path $dir)) {
  New-Item -ItemType Directory -Force $dir | Out-Null
  icacls $dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null
}
& node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON (Join-Path $PSScriptRoot 'update-tools.mjs') key $dir (Resolve-Path $config).Path
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host ''
Write-Host 'Done: the update key is created, and its public half is written to update.config.json.' -ForegroundColor Green
Write-Host "Keep a copy of $dir together with the other keys." -ForegroundColor Yellow

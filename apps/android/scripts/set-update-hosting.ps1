# Says where updates live: a Cloudflare R2 bucket and its public address. Writes
#   %USERPROFILE%\.qday-wallet\update-hosting.json   (for publish-update.ps1)
# and the manifest address <PublicUrl>/android/latest.json into apps\android\update.config.json (for the app).
# Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\set-update-hosting.ps1 -Bucket qday-wallet -PublicUrl https://pub-xxxx.r2.dev
param([Parameter(Mandatory = $true)][string]$Bucket, [Parameter(Mandatory = $true)][string]$PublicUrl)
$ErrorActionPreference = 'Stop'
$PublicUrl = $PublicUrl.TrimEnd('/')
if ($PublicUrl -notmatch '^https://') { Write-Host 'The address must start with https://' -ForegroundColor Red; exit 1 }
$dir = Join-Path $env:USERPROFILE '.qday-wallet'
if (-not (Test-Path $dir)) { Write-Host "No folder $dir. Create the keys first." -ForegroundColor Red; exit 1 }
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $dir 'update-hosting.json'), (@{ bucket = $Bucket; publicUrl = $PublicUrl } | ConvertTo-Json) + "`n", $utf8)
$configPath = (Resolve-Path (Join-Path $PSScriptRoot '..\update.config.json')).Path
$config = [IO.File]::ReadAllText($configPath, $utf8) | ConvertFrom-Json
$config.manifestUrl = "$PublicUrl/android/latest.json"
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json) + "`n", $utf8)
Write-Host "Done. The app will check $PublicUrl/android/latest.json" -ForegroundColor Green

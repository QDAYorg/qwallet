# Publishes an app update that installed copies offer with the "Update" button:
# sets the version, builds the phone APK with the own signing key, signs the manifest with the update key
# and uploads both to Cloudflare R2. Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\publish-update.ps1 -Version 0.3.1 -Notes "What is new, in a sentence or two"
# -NoUpload builds and signs only (files in release\update at the repo root). -BaseUrl overrides the public address
# (used for testing with a local server).
# -Channel beta publishes to android/beta.json only: just the phones with Beta versions on (Settings, About) see it.
# -Channel stable (the default) writes android/latest.json, which every phone reads (beta phones too).
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$Notes,
  [ValidateSet('stable', 'beta')][string]$Channel = 'stable',
  [switch]$NoUpload,
  [switch]$Emulator,
  [string]$BaseUrl
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding $false
$app = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$wallet = (Resolve-Path (Join-Path $app '..\..')).Path
$keys = Join-Path $env:USERPROFILE '.qday-wallet'
function Stop-With([string]$msg) { Write-Host $msg -ForegroundColor Red; exit 1 }

if (-not (Test-Path (Join-Path $keys 'signing.properties'))) { Stop-With 'No APK signing key: run make-signing-key.ps1' }
if (-not (Test-Path (Join-Path $keys 'update-key.json'))) { Stop-With 'No update key: run make-update-key.ps1' }
$updateKey = [IO.File]::ReadAllText((Join-Path $keys 'update-key.json'), $utf8) | ConvertFrom-Json
$config = [IO.File]::ReadAllText((Join-Path $app 'update.config.json'), $utf8) | ConvertFrom-Json
if (-not $Emulator -and $config.publicKey -ne $updateKey.publicKey) { Stop-With 'update.config.json does not know this update key: run make-update-key.ps1 again on a clean copy, or fix publicKey' }
if (-not $BaseUrl) {
  if (-not (Test-Path (Join-Path $keys 'update-hosting.json'))) { Stop-With 'No update hosting set: run set-update-hosting.ps1' }
  $hosting = [IO.File]::ReadAllText((Join-Path $keys 'update-hosting.json'), $utf8) | ConvertFrom-Json
  $BaseUrl = $hosting.publicUrl
  if ($config.manifestUrl -ne "$BaseUrl/android/latest.json") { Stop-With 'update.config.json has another manifest address: run set-update-hosting.ps1' }
}
$BaseUrl = $BaseUrl.TrimEnd('/')

# version 0.3.1 is versionCode 301; never lower than the current one
if ($Version -notmatch '^(\d+)\.(\d+)\.(\d+)$') { Stop-With 'The version must look like 0.3.1' }
$code = [int]$Matches[1] * 10000 + [int]$Matches[2] * 100 + [int]$Matches[3]
$gradle = Join-Path $app 'android\app\build.gradle'
$g = [IO.File]::ReadAllText($gradle, $utf8)
$current = [int]([regex]::Match($g, 'versionCode (\d+)').Groups[1].Value)
if ($code -le $current) { Stop-With "Version $Version ($code) is not newer than the current one ($current)" }
$g = [regex]::Replace($g, 'versionCode \d+', "versionCode $code")
$g = [regex]::Replace($g, 'versionName "[^"]*"', "versionName ""$Version""")
[IO.File]::WriteAllText($gradle, $g, $utf8)

if ($Emulator) { & (Join-Path $PSScriptRoot 'build-apk.ps1') -Emulator } else { & (Join-Path $PSScriptRoot 'build-apk.ps1') }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$out = Join-Path $wallet 'release\update'
New-Item -ItemType Directory -Force $out | Out-Null
$apkName = "qday-wallet-$Version.apk"
$apk = Join-Path $out $apkName
Copy-Item (Join-Path $app 'android\app\build\outputs\apk\release\app-release.apk') $apk -Force
$sha = (Get-FileHash -Algorithm SHA256 $apk).Hash.ToLower()
$notesFile = Join-Path $env:TEMP 'qwallet-update-notes.txt'
[IO.File]::WriteAllText($notesFile, $Notes, $utf8)
$manifestName = if ($Channel -eq 'beta') { 'beta.json' } else { 'latest.json' }
$manifest = Join-Path $out $manifestName
& node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON (Join-Path $PSScriptRoot 'update-tools.mjs') sign $keys $Version "$BaseUrl/android/$apkName" $sha $notesFile $manifest
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Remove-Item $notesFile -ErrorAction SilentlyContinue
Write-Host "APK: $apk"
Write-Host "SHA-256: $sha"

if ($NoUpload) { Write-Host 'Files are ready, upload skipped (-NoUpload).' -ForegroundColor Yellow; exit 0 }
Set-Location $wallet
& npx.cmd --yes wrangler@4 r2 object put "$($hosting.bucket)/android/$apkName" --file $apk --content-type application/vnd.android.package-archive --remote
if ($LASTEXITCODE -ne 0) { Stop-With 'Could not upload the APK' }
# the manifest goes last: phones never see an update whose file is not there yet
& npx.cmd --yes wrangler@4 r2 object put "$($hosting.bucket)/android/$manifestName" --file $manifest --content-type application/json --cache-control no-cache --remote
if ($LASTEXITCODE -ne 0) { Stop-With 'Could not upload the manifest' }
$check = Invoke-WebRequest -UseBasicParsing "$BaseUrl/android/$($manifestName)?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
if ($check.StatusCode -ne 200) { Stop-With 'The manifest cannot be read at its public address' }
if ($Channel -eq 'beta') { Write-Host "Beta published: $Version. Only phones with Beta versions on will see it." -ForegroundColor Green }
else { Write-Host "Published: $Version. Phones will show the Update button on their next start or within a day." -ForegroundColor Green }

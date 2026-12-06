# Creates QWallet's own APK signing key, outside the repository:
#   %USERPROFILE%\.qday-wallet\release.keystore   the key (RSA 4096, valid 100 years)
#   %USERPROFILE%\.qday-wallet\signing.properties where Gradle finds it, with the password
# You type the password here; nothing else ever sees it. Run once, from the repo root:
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\make-signing-key.ps1
# keytool comes from JDK 17 (QWALLET_JAVA_HOME or JAVA_HOME, as in build-apk.ps1).
# Back up both files and the password (a password manager is fine). Without them the next version cannot be
# installed over the current one: the app would have to be removed and the wallet restored from the phrase.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.qday-wallet'
$store = Join-Path $dir 'release.keystore'
$props = Join-Path $dir 'signing.properties'
# JDK 17: QWALLET_JAVA_HOME, else the default Temurin 17 install, else JAVA_HOME
$jdk = @($env:QWALLET_JAVA_HOME, "$env:LOCALAPPDATA\Programs\Temurin\jdk-17.0.21+9", $env:JAVA_HOME) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'bin\java.exe')) } | Select-Object -First 1

if (Test-Path $store) {
  Write-Host "A key already exists: $store. Not creating a new one, so the old one is not lost." -ForegroundColor Yellow
  exit 1
}
if (-not $jdk) {
  Write-Host 'JDK 17 not found: set QWALLET_JAVA_HOME (or JAVA_HOME) to its folder.' -ForegroundColor Red
  exit 1
}
$keytool = Join-Path $jdk 'bin\keytool.exe'

function Read-Plain([string]$prompt) {
  $s = Read-Host -Prompt $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
$p1 = Read-Plain 'Password for the key (at least 10 characters)'
if ($p1.Length -lt 10) { Write-Host 'The password is too short.' -ForegroundColor Red; exit 1 }
$p2 = Read-Plain 'Again'
if ($p1 -ne $p2) { Write-Host 'The passwords do not match.' -ForegroundColor Red; exit 1 }

New-Item -ItemType Directory -Force $dir | Out-Null
# only this Windows user can read the folder
icacls $dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null

$env:QWALLET_KS_PASS = $p1
try {
  & $keytool -genkeypair -keystore $store -storetype PKCS12 -alias qwallet -keyalg RSA -keysize 4096 -validity 36500 -dname 'CN=QWallet' -storepass:env QWALLET_KS_PASS -keypass:env QWALLET_KS_PASS
  if ($LASTEXITCODE -ne 0) { throw 'keytool could not create the key' }
  # Java properties: backslashes escaped; written as UTF-8 without BOM (Gradle reads it as UTF-8)
  $esc = $p1.Replace('\', '\\')
  $path = $store.Replace('\', '/')
  $text = "storeFile=$path`nstorePassword=$esc`nkeyAlias=qwallet`nkeyPassword=$esc`n"
  [IO.File]::WriteAllText($props, $text, (New-Object Text.UTF8Encoding $false))
  Write-Host ''
  Write-Host 'Done. Certificate fingerprint (SHA-256):' -ForegroundColor Green
  & $keytool -list -v -keystore $store -storepass:env QWALLET_KS_PASS | Select-String 'SHA256:'
} finally {
  Remove-Item Env:QWALLET_KS_PASS -ErrorAction SilentlyContinue
  $p1 = $null; $p2 = $null
}
Write-Host ''
Write-Host "Keep a copy of the folder $dir and the password: without them the next version cannot be installed over this one." -ForegroundColor Yellow

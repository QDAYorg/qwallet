# Builds the Android APK. The JS bundle is always rebuilt: Gradle does not see environment variables as
# inputs, so without this a phone build could reuse a bundle made with demo data for the emulator.
# Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\build-apk.ps1            (phone, arm64)
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\build-apk.ps1 -Emulator  (x86_64 with demo data)
# Needs JDK 17 (QWALLET_JAVA_HOME or JAVA_HOME) and the Android SDK (ANDROID_HOME, default %LOCALAPPDATA%\Android\Sdk).
param([switch]$Emulator)
$ErrorActionPreference = 'Stop'
$android = Join-Path $PSScriptRoot '..\android'
# JDK 17: QWALLET_JAVA_HOME, else the default Temurin 17 install, else JAVA_HOME
$jdk = @($env:QWALLET_JAVA_HOME, "$env:LOCALAPPDATA\Programs\Temurin\jdk-17.0.21+9", $env:JAVA_HOME) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'bin\java.exe')) } | Select-Object -First 1
if (-not $jdk) { Write-Error 'JDK 17 not found: set QWALLET_JAVA_HOME (or JAVA_HOME) to its folder.' }
$env:JAVA_HOME = $jdk
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
if (-not (Test-Path $env:ANDROID_HOME)) { Write-Error "Android SDK not found in $($env:ANDROID_HOME): set ANDROID_HOME to its folder." }
$env:NODE_ENV = 'production'
if ($Emulator) { $env:EXPO_PUBLIC_DEMO = '1'; $arch = 'x86_64' } else { Remove-Item Env:EXPO_PUBLIC_DEMO -ErrorAction SilentlyContinue; $arch = 'arm64-v8a' }
foreach ($d in @("$android\app\build\generated\assets\react", "$android\app\build\intermediates\assets", "$env:TEMP\metro-cache")) {
  if (Test-Path $d) { Remove-Item -Recurse -Force $d }
}
# which key signs the APK: the wallet's own (scripts/make-signing-key.ps1); Expo's public debug key only for the emulator
$extra = @()
if (Test-Path "$env:USERPROFILE\.qday-wallet\signing.properties") { 'Signing: own release key' }
elseif ($Emulator) { 'Signing: Expo debug key (emulator only)'; $extra = @('-PdebugSigned') }
else { Write-Error 'No release key: run scripts\make-signing-key.ps1 first. A phone build is never signed with the public debug key.' }
& "$android\gradlew.bat" -p $android assembleRelease "-PreactNativeArchitectures=$arch" @extra --console=plain
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
"APK: $android\app\build\outputs\apk\release\app-release.apk"

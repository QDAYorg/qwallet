#!/usr/bin/env bash
# Dev helper (Git Bash): drives the app in a running emulator through adb and saves screenshots.
# The emulator needs a PIN and an enrolled fingerprint (adb emu finger touch 1 simulates the touch).
# Usage: bash apps/android/scripts/emulator-shots.sh <apk> <output folder>
set -u
export MSYS_NO_PATHCONV=1
A="${ADB:-$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe}"
APK="$1"
OUT="$2"
mkdir -p "$OUT"
PKG=xyz.qdaynft.wallet

dump() { "$A" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; "$A" shell cat /sdcard/ui.xml; }
# centre of the first node whose text (or content-desc) matches exactly
center() {
  local b
  b=$(dump | grep -o "<node [^>]*\(text\|content-desc\)=\"$1\"[^>]*>" | head -1 | grep -o 'bounds="[^"]*"' | grep -o '[0-9]\+' | tr '\n' ' ')
  [ -z "$b" ] && return 1
  set -- $b
  echo "$(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))"
}
tap() {
  local xy
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    xy=$(center "$1") && { "$A" shell input tap $xy; sleep 1.2; return 0; }
    sleep 1
  done
  echo "not found: $1" >&2
  return 1
}
shot() { sleep "${2:-1.5}"; "$A" exec-out screencap -p >"$OUT/$1.png"; echo "shot $1"; }
# touch the fingerprint sensor while the system fingerprint dialog is up (it can appear late on a cold emulator)
finger() {
  for _ in 1 2 3 4 5 6 7 8; do
    sleep 1.5
    "$A" shell dumpsys window | grep -q "mCurrentFocus=.*BiometricPrompt" || { [ "${seen:-}" = 1 ] && break; continue; }
    seen=1
    "$A" emu finger touch 1 >/dev/null
    sleep 0.8
    "$A" emu finger remove 1 >/dev/null
  done
  seen=
  sleep 1.5
}
back() { "$A" shell input keyevent 4; sleep 1; }

# keep the screen on and unlocked for the whole run (PIN 1111 is the emulator's test PIN)
"$A" shell svc power stayon true
"$A" shell settings put system screen_off_timeout 1800000
"$A" shell input keyevent 224
"$A" shell wm dismiss-keyguard
sleep 1
"$A" shell input text 1111
"$A" shell input keyevent 66
sleep 1
"$A" uninstall "$PKG" >/dev/null 2>&1
"$A" install -r "$APK" | tail -1
"$A" shell input keyevent 224
"$A" shell wm dismiss-keyguard
"$A" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
shot 01-welcome 6

tap "Create wallet"
shot 02-words 2
# the words screen is FLAG_SECURE (screenshots come out black), but the accessibility tree has the words
WORDS=$(dump | grep -o 'text="[a-z]\+"' | sed 's/text="//; s/"//' | tr '\n' ' ')
tap "I saved the phrase"
shot 03-check 1
for n in $(dump | grep -o 'Word [0-9]\+' | grep -o '[0-9]\+'); do
  w=$(echo "$WORDS" | awk -v i="$n" '{print $i}')
  xy=$(dump | grep -o "<node [^>]*class=\"android.widget.EditText\"[^>]*>" | grep -v "text=\"[a-z]" | head -1 | grep -o 'bounds="[^"]*"' | grep -o '[0-9]\+' | tr '\n' ' ')
  set -- $xy
  "$A" shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))
  "$A" shell input text "$w"
  sleep 0.5
done
"$A" shell input keyevent 111
tap "Save with fingerprint"
finger
shot 04-home 5
# ONLY_HOME=1: stop after the home screen (quick layout checks)
[ "${ONLY_HOME:-}" = 1 ] && { echo done; exit 0; }

# a second wallet on the same phrase
tap "Wallet 1"
tap "Add wallet"
tap "New from phrase"
finger
tap "Wallet 2"
shot 04b-wallets 1.5
tap "Wallet 1"
sleep 1

tap "Receive"
shot 05-receive
tap "Bitcoin"
shot 06-receive-btc
back
back
tap "SOL"
shot 07-send 2
back
tap "Contacts"
shot 08-contacts
back
tap "DeFi"
shot 09-defi 2
tap "History"
shot 10-activity
# Settings is the gear at the top of Home; it has no text label, so this tap may need coordinates
tap "Settings"
shot 11-settings
"$A" shell input swipe 540 1900 540 500 400
shot 11b-settings-more 1
"$A" shell input swipe 540 600 540 2000 400
sleep 1
tap "Networks and custom RPCs"
shot 12-networks 1.5
back
# scale slider: tap its middle (120%), just above the "120%" mark under it
xy=$(center "120%")
set -- $xy
"$A" shell input tap "$1" $(( $2 - 80 ))
sleep 1.5
shot 13b-settings-120 1
tap "Home"
shot 13-home-120 2
# pull down to refresh
"$A" shell input swipe 540 700 540 1700 600
shot 14-pull-refresh 0.3
echo done

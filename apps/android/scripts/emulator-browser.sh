#!/usr/bin/env bash
# Dev helper (Git Bash): after emulator-shots.sh created a wallet (ONLY_HOME=1 is enough), checks the token
# screen, the swap list, the history and the dApp browser: opens eip6963.org, connects QWallet through the
# site's own wallet list and approves it in the app.
# Usage: bash apps/android/scripts/emulator-browser.sh <output folder>
set -u
export MSYS_NO_PATHCONV=1
A="${ADB:-$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe}"
OUT="$1"
mkdir -p "$OUT"

dump() { "$A" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; "$A" shell cat /sdcard/ui.xml; }
# centre of the first node whose text or content-desc contains $1 (exact match when $2 = exact)
center() {
  local pat b
  if [ "${2:-}" = exact ]; then pat="\\(text\\|content-desc\\)=\"$1\""; else pat="\\(text\\|content-desc\\)=\"[^\"]*$1[^\"]*\""; fi
  b=$(dump | grep -o "<node [^>]*$pat[^>]*>" | head -1 | grep -o 'bounds="[^"]*"' | grep -o '[0-9]\+' | tr '\n' ' ')
  [ -z "$b" ] && return 1
  set -- $b
  echo "$(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))"
}
tap() {
  local xy
  for _ in $(seq 1 "${3:-10}"); do
    xy=$(center "$1" "${2:-}") && { "$A" shell input tap $xy; sleep 1.5; return 0; }
    sleep 1.5
  done
  echo "not found: $1" >&2
  return 1
}
shot() { sleep "${2:-1.5}"; "$A" exec-out screencap -p >"$OUT/$1.png"; echo "shot $1"; }
back() { "$A" shell input keyevent 4; sleep 1.2; }

# the fingerprint prompt: touch the emulator sensor while the system dialog is up
finger() {
  for _ in 1 2 3 4 5 6 7 8; do
    sleep 1.5
    "$A" shell dumpsys window | grep -q "mCurrentFocus=.*BiometricPrompt" || continue
    "$A" emu finger touch 1 >/dev/null; sleep 0.8; "$A" emu finger remove 1 >/dev/null
    return 0
  done
}

focus() { "$A" shell dumpsys window | grep mCurrentFocus; }
focus | grep -q "xyz.qdaynft.wallet/" || { "$A" shell monkey -p xyz.qdaynft.wallet -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 4; }
# app lock: the lock screen asks for the fingerprint by itself; if that prompt was dismissed, press its button
if focus | grep -q BiometricPrompt; then
  finger
  sleep 2
elif center "Unlock with fingerprint" >/dev/null; then
  tap "Unlock with fingerprint"
  finger
  sleep 2
fi

# token screen with its chart
tap "BTC  Bitcoin" exact
shot 15-token 4
back
# swap: the list of coins to receive
tap "Swap" exact
tap "USDC" exact
shot 16-swap-pick 5
back
back
# history with coin logos
tap "History" exact
shot 17-history
# the browser: eip6963.org lists the EVM wallets a page can see and connects to one. Heavy sites such as jup.ag
# (WebGL) crash the emulator's software GPU, so they are checked on a phone instead.
tap "Browser" exact
shot 18-browser 3
tap "App or site address" exact
"$A" shell input text "eip6963.org"
"$A" shell input keyevent 66
shot 19-site 20
# the site's button, then the wallet's own approval sheet (a window of its own over the page)
tap "Connect" exact 8
shot 20-approve 3
tap "Connect" exact 6
shot 21-connected 5
echo "site says:"
dump | grep -o 'text="[^"]*"' | grep -E "QWallet|Connected|0x[0-9a-fA-F]{2}" | head -6
echo done

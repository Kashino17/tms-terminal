#!/bin/bash
# Installs the TMS watch app on the paired Galaxy Watch over wireless adb.
# Waits until the watch shows up (wake it: screen on, WLAN on), then installs
# and hands it server address + token, so nothing has to be typed on the watch.
#   ./install.sh [ws://192.168.10.41:8767]
set -u
URL="${1:-ws://$(ipconfig getifaddr en0):8767}"
APK="$(dirname "$0")/app/build/outputs/apk/release/app-release.apk"
TOKEN="$(cd "$(dirname "$0")/../server" && node -e "console.log(require('./dist/server/src/auth/jwt.service').generateToken())")"
echo "Warte auf die Uhr (Bildschirm an, WLAN an) …"
for i in $(seq 1 300); do
  S=$(adb devices | awk 'NR>1 && $2=="device" && $1 ~ /:/ {print $1; exit}')
  if [ -z "$S" ]; then
    EP=$(adb mdns services | awk '/_adb-tls-connect/ {print $3; exit}')
    [ -n "$EP" ] && adb connect "$EP" >/dev/null 2>&1 && S=$(adb devices | awk 'NR>1 && $2=="device" && $1 ~ /:/ {print $1; exit}')
  fi
  if [ -n "$S" ]; then
    echo "Uhr gefunden: $S"
    adb -s "$S" install -r "$APK" | tail -1 || exit 1
    adb -s "$S" shell am start -n com.tms.terminal/com.tms.watch.MainActivity --es url "$URL" --es token "$TOKEN" | tail -1
    echo "Fertig: $URL"
    exit 0
  fi
  sleep 2
done
echo "Uhr nicht gefunden"; exit 1

#!/bin/bash
# TMS Terminal aufs iPhone/iPad: bauen, signieren, installieren — ein Befehl.
#
#   ./ios-install.sh            alle angeschlossenen iPhones/iPads
#   ./ios-install.sh <UDID>     nur dieses Gerät
#
# Signiert mit dem kostenlosen Apple-Team (Personal Team): die App läuft dann
# 7 Tage, danach einfach dieses Skript noch einmal ausführen (Daten bleiben).
# Voraussetzung am Gerät: Entwicklermodus an, dem Mac vertraut.
#
# Das Team kommt aus dem eigenen „Apple Development“-Zertifikat im Schlüsselbund
# (Xcode › Einstellungen › Accounts). Anders wählen: TMS_IOS_TEAM=<Team-ID>.
# Die App-Kennung ist com.tms.terminal.<Team-ID> — jedes Team hat seine eigene.
# Anleitung für ein neues Gerät/einen neuen Mac: docs/IPHONE.md
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[34m⟳\033[0m  %s\n' "$1"; }
ok()  { printf '\033[32m✓\033[0m  %s\n' "$1"; }
die() { printf '\033[31m✗\033[0m  %s\n' "$1"; exit 1; }

# ── Apple-Team ───────────────────────────────────────────────────────────────
TEAMS=$(security find-certificate -a -c "Apple Development" -p 2>/dev/null \
  | awk '/BEGIN CERT/{c=""} {c=c $0 "\n"} /END CERT/{printf "%s", c | "openssl x509 -noout -subject"; close("openssl x509 -noout -subject")}' 2>/dev/null \
  | sed -n 's/.*OU *= *\([A-Z0-9]\{10\}\).*/\1/p' | sort -u)
if [ -n "${TMS_IOS_TEAM:-}" ]; then TEAM="$TMS_IOS_TEAM"
elif printf '%s\n' $TEAMS | grep -qx VX77WGZ6WB; then TEAM=VX77WGZ6WB
else TEAM=$(printf '%s\n' $TEAMS | head -1); fi
[ -n "$TEAM" ] || die "Kein Apple-Entwickler-Zertifikat — Xcode › Einstellungen › Accounts: mit der Apple-ID anmelden, dann „Manage Certificates…“ › + › Apple Development. Siehe docs/IPHONE.md"
BUNDLE="com.tms.terminal.$TEAM"
ok "Apple-Team $TEAM · App-Kennung $BUNDLE"

VERSION=$(node -e "console.log(require('./app.json').expo.version)")
PLIST=ios/TMSTerminal/Info.plist
LOG="${TMPDIR:-/tmp}/tms-ios-build.log"

# ── Geräte ────────────────────────────────────────────────────────────────────
JSON=$(mktemp)
xcrun devicectl list devices --json-output "$JSON" >/dev/null 2>&1 || true
if [ $# -ge 1 ]; then DEVICES="$1"; else
  DEVICES=$(node -e '
    const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result.devices;
    console.log(d.filter((x) => x.hardwareProperties?.reality === "physical"
      && ["iOS","iPadOS"].includes(x.hardwareProperties?.platform)
      && x.connectionProperties?.pairingState === "paired"
      && x.connectionProperties?.tunnelState !== "unavailable")
      .map((x) => x.hardwareProperties.udid).join(" "));' "$JSON")
fi
rm -f "$JSON"
[ -n "$DEVICES" ] || die "Kein iPhone/iPad gefunden — per Kabel anschließen und „Vertrauen“ tippen."

# ── Bauen (einmal für alle Geräte) ───────────────────────────────────────────
say "Baue TMS Terminal v$VERSION für iPhone/iPad (dauert einige Minuten) …"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" -c "Set :CFBundleVersion $VERSION" "$PLIST"
npm run -s build:season2 >/dev/null
export LANG=en_US.UTF-8
(cd ios && pod install >/dev/null) || die "pod install fehlgeschlagen"
FIRST=${DEVICES%% *}
if ! xcodebuild -workspace ios/TMSTerminal.xcworkspace -scheme TMSTerminal -configuration Release \
    -destination "id=$FIRST" -derivedDataPath ios/build/dd-device \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
    DEVELOPMENT_TEAM="$TEAM" PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE" build >"$LOG" 2>&1; then
  grep -E "error:|Developer Mode|No Accounts|provisioning" "$LOG" | sort -u | head -8
  die "Bauen fehlgeschlagen — ganzes Protokoll: $LOG"
fi
APP=ios/build/dd-device/Build/Products/Release-iphoneos/TMSTerminal.app
ok "Gebaut."

# ── Installieren ─────────────────────────────────────────────────────────────
for D in $DEVICES; do
  say "Installiere auf $D …"
  if xcrun devicectl device install app --device "$D" "$APP" >"$LOG" 2>&1; then ok "Installiert."
  else grep -iE "error|developer mode|trust" "$LOG" | head -4; die "Installieren fehlgeschlagen — Entwicklermodus an?"; fi
done
ok "Fertig: TMS Terminal v$VERSION. Läuft 7 Tage, dann ./ios-install.sh erneut."

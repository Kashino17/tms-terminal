# TMS Terminal aufs iPhone

Für ein eigenes iPhone (z. B. iPhone 17) und einen eigenen Mac. Kein Apple-Bezahlkonto
nötig — eine normale Apple-ID reicht. Die App läuft dann **7 Tage**, danach einmal neu
installieren (ein Befehl, Daten bleiben).

Die App verbindet sich mit dem **TMS-Server auf deinem Mac**. Also braucht es beides:
den Server (Teil 1) und die App (Teil 2).

## Was du brauchst

- Mac mit Apple-Chip, aktuelles macOS
- **Xcode** aus dem App Store (einmal starten, Zusatzkomponenten installieren lassen)
- **Node.js 22 oder neuer** (`brew install node`) und **CocoaPods** (`brew install cocoapods`)
- **Tailscale** auf Mac und iPhone, gleiches Konto (die Verbindung läuft darüber)
- Zugriff auf dieses Repo (privat — Einladung von Kashino17)

```bash
git clone https://github.com/Kashino17/tms-terminal.git
cd tms-terminal
git checkout feat/fernzugriff
```

## Teil 1 — Server auf dem Mac

```bash
cd server
npm install
npm run build
npm install -g .          # stellt den Befehl `tms-terminal` bereit
tms-terminal setup        # Passwort für die App festlegen, richtet auch das Diktat ein
tms-terminal start        # startet den Server (Port 8767)
```

Später aktualisieren: `tms-terminal update` (holt den neuen Stand, baut, startet neu).

## Teil 2 — App aufs iPhone

**Einmalig am Mac:** Xcode › Einstellungen › Accounts › `+` › mit der Apple-ID anmelden.
Dann das Konto auswählen › **Manage Certificates…** › `+` › **Apple Development**.

**Einmalig am iPhone:**
1. Per Kabel an den Mac, „Diesem Computer vertrauen“ tippen.
2. Einstellungen › Datenschutz & Sicherheit › **Entwicklermodus** an (iPhone startet neu).

**Installieren:**

```bash
cd mobile
npm install
./ios-install.sh
```

Das Skript nimmt automatisch dein eigenes Apple-Team und baut ein paar Minuten.

**Beim ersten Öffnen:** iPhone › Einstellungen › Allgemein › **VPN & Geräteverwaltung** ›
dein Apple-Konto › **Vertrauen**.

In der App den Server hinzufügen: die Tailscale-Adresse des Macs (`tailscale ip -4`),
Port `8767`, das Passwort aus `tms-terminal setup`.

## Nach 7 Tagen

Die App öffnet sich nicht mehr? iPhone anschließen und im Ordner `mobile`:

```bash
./ios-install.sh
```

## Hilfe

| Meldung | Lösung |
|---|---|
| „Kein Apple-Entwickler-Zertifikat“ | Xcode › Einstellungen › Accounts: anmelden und Apple-Development-Zertifikat anlegen (siehe oben) |
| „Kein iPhone/iPad gefunden“ | Kabel prüfen, am iPhone „Vertrauen“ tippen, Entwicklermodus an |
| „Installieren fehlgeschlagen“ | Entwicklermodus an? iPhone entsperrt? |
| Bauen schlägt fehl | Das Protokoll steht in der Meldung; meist hilft Xcode einmal öffnen und Lizenz bestätigen (`sudo xcodebuild -license accept`) |
| Mehrere Apple-Konten am Mac | `TMS_IOS_TEAM=<Team-ID> ./ios-install.sh` (Team-ID steht in Xcode › Accounts) |

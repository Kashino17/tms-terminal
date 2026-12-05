# Rem hört zu wie ChatGPT – Design

_Stand 2026-12-05. Baut auf Rem Live Teil 1 (v1.163.x) auf._

## Warum

Erster echter Einsatz am Fold (05.12.):
- Rem erkannte das Satzende nicht. Android hebt in Sprechpausen das Raumrauschen bis ~10 dB unter die Stimme. Die Pegel-Erkennung auf dem Handy rät dabei.
- Neben dem Nutzer sprachen andere Leute. Whisper schrieb ihre Sätze mit, und Rem antwortete darauf.
- Man sah nicht, was Rem verstanden hat, bis sie (falsch) antwortete.
- Rem gab es nur im Raum. Für eine schnelle Frage zwischendurch musste man ihn öffnen.

Nutzerwunsch:
- Wie ChatGPT/Claude: Worte erscheinen live beim Sprechen.
- Gedrückt halten zum Sprechen.
- Rem schwebt wie die Diktat-Bubble überall mit, auch außerhalb der App.
- Außerhalb des Raums ist Rem stumm, bis man sie gedrückt hält. Im Raum frei sprechen, so effizient wie möglich.

## Was die Vorbilder tun (Recherche)

**OpenAI Realtime / ChatGPT Voice:**
- Das Ende einer Äußerung erkennt der **Server**, nicht das Handy. Es gibt zwei Verfahren:
  - `server_vad`: Schwelle 0,5, 300 ms Vorlauf, 500 ms Stille.
  - `semantic_vad`: wartet länger, wenn der Satz inhaltlich unfertig klingt (Höchstwartezeit 2/4/8 s je nach `eagerness`).
- Das Mitschreiben kommt als Strom von Teilstücken (`…input_audio_transcription.delta`), danach folgt `completed`.
- Ins-Wort-fallen: Bei `speech_started` wird Rems Ton abgeschnitten, und zwar auf das, was schon gehört wurde (`conversation.item.truncate`).
- Echo: WebRTC mit Echo-Unterdrückung. Zusätzlich empfiehlt OpenAI am iPhone „Voice Isolation“ gegen Fehl-Unterbrechungen.

**Claude Voice:**
- Wählbar zwischen Freisprechen und Gedrückt-halten.
- Rundenbasiert: hört nicht, während es spricht.
- Zeigt Text live mit.

**Übernommen:**
- Der Server erkennt das Satzende.
- Es entscheidet ein neuronaler Sprach-Detektor statt der Lautstärke.
- Ein „semantischer“ Aufschub bei unfertigen Sätzen.
- Live-Teiltext.
- Gedrückt-halten als zweiter Modus.
- Ins-Wort-fallen zuletzt, mit Echo-Unterdrückung.

## Ziele

1. **Live-Text:** Deine Worte erscheinen spätestens ~0,6 s, nachdem du sie gesagt hast.
2. **Satzende im Freisprechen:** zuverlässig, auch in lauten Räumen. Kein Satz läuft mehr bis zu einer Kappe.
3. **Gedrückt halten:**
   - Im Raum (großer Orb), am Rem-Kreis in der App und an der Rem-Blase überall.
   - Loslassen schickt sofort ab, ohne Wartezeit.
   - Nur gehaltener Ton zählt, also keine fremden Stimmen.
4. **Rem überall:** Eine schwebende Rem-Blase außerhalb der App, wie die Diktat-Bubble.
   - Stumm, solange sie nicht gehalten wird.
   - Antwortet mit Stimme und einer kleinen Sprechblase.
5. **Ins-Wort-fallen per Stimme** im Raum (letzte Phase).

**Nicht-Ziele:**
- Sprecher-Erkennung („nur meine Stimme“). Dafür gibt es Gedrückt-halten.
- iPhone-Overlay (iOS erlaubt keine Overlays).
- Cloud-Dienste. Alles bleibt lokal.

**Anti-Ziel:** Rem hört außerhalb des Raums nie ungefragt mit.

## Ansätze

| | Satzende + Live-Text | Bewertung |
|---|---|---|
| **A (gewählt)** | **Auf dem Mac:** Handy streamt Ton, Mac dekodiert, Silero-VAD entscheidet, Whisper schreibt fortlaufend mit | Robust gegen Rauschen, ein Ort für Logik und Tests (echte Fold-Aufnahmen als Prüfstand), Handy bleibt dumm |
| B | Auf dem Handy: bessere Pegel-Logik + Android-Spracherkenner für Live-Text | Zwei Erkenner, die sich widersprechen; Android-Erkenner und Aufnahme teilen sich das Mikro nicht |
| C | Mac, aber nur Whisper-Teilergebnisse ohne VAD | Whisper halluziniert auf Rauschen („Untertitel vom hr“); Satzende bleibt geraten |

## Entwurf

### 1. Zuhören auf dem Mac (`server/src/rem/listener.ts`, neu)

- **Datenweg:** Das Handy streamt den Mikro-Ton über das bestehende Upload-Protokoll (`dictation:start/chunk/end` mit `rem-…`-Kennung). Der Server leitet `rem-`-Kennungen an den **RemListener** statt an den Diktat-Manager. Nachholen nach Verbindungsabbruch funktioniert damit wie bisher.
- **Dekodieren:** fortlaufend zu 16-kHz-PCM. Den ADTS-Dekoder des Diktats verwende ich wieder.
- **Sprach-Detektor:** Silero VAD (pip `silero-vad`, ~2 MB, nutzt das vorhandene `torch` in `server/audio/.venv-mlx`).
  - Läuft in einem **eigenen kleinen Python-Sidecar** `server/audio/rem_vad_sidecar.py`, damit das Diktat-Whisper unberührt bleibt.
  - Bekommt 32-ms-Rahmen und antwortet mit Sprach-Wahrscheinlichkeiten. Zustand je Strom.
- **Freisprechen, Satzende:**
  - Start: Wahrscheinlichkeit ≥ 0,5 für ≥ 200 ms. Ab da zählt die Äußerung, mit 300 ms Vorlauf.
  - Ende: 600 ms unter 0,35.
  - Semantischer Aufschub: Endet der Live-Text unfertig (kein Satzzeichen, oder „und/aber/äh/also/weil…“ am Ende), wartet Rem bis 1,5 s.
  - Kappe 60 s.
- **Gedrückt halten:** Das Handy sendet beim Loslassen `rem:ptt_end`. Der Server beendet die Äußerung sofort, also ohne Stille-Wartezeit. Der Detektor schneidet nur noch die Stille vorne und hinten ab.
- **Live-Text:**
  - Während gesprochen wird, schreibt Whisper alle ~500 ms den aktuellen Stand mit: feste Stücke bis zur letzten inneren Pause ≥ 350 ms, plus das laufende Ende.
  - Gesendet wird `rem:partial {utt, text, final:false}`.
  - Am Ende kommt der letzte Rest, dann `final:true`. Danach bekommt die Sitzung den Text (`hear`).
  - Gleiches Modell wie das Diktat (large-v3, MLX), gleiches Wörterbuch.
- **Fremdgeräusch-Schutz:** Äußerungen ohne Wörter oder unter 0,4 s Sprache werden verworfen und nie an Rem gegeben. Bekannte Whisper-Halluzinationen wie „Untertitel…“ oder „Vielen Dank fürs Zuschauen“ ebenso.
- **Protokoll:** `[rem] heard … (speech 2.1s, end by pause|ptt|cap, partials n, final +ms)`.

### 2. Raum (App)

- **Freisprechen** (Standard im Raum):
  - Das Mikro streamt durchgehend, solange Rem zuhört. Der Mac entscheidet, was eine Äußerung ist.
  - Die Pegel-Erkennung auf dem Handy treibt nur noch die Orb-Balken.
  - Die Aufnahme wird nach 30 s ohne Sprache erneuert.
- **Halten:** Großen Orb gedrückt halten heißt sprechen.
  - Der Orb leuchtet, und „Halten zum Sprechen“ erscheint als Hinweis beim ersten Mal.
  - Loslassen schickt ab. Solange gehalten wird, ist das Freisprechen ausgesetzt.
  - Ein Tipp bleibt wie bisher: Rem unterbrechen bzw. Stummschaltung aufheben.
- **Live-Text:** In der „Du“-Zeile erscheinen die Worte grau. Beim Endergebnis werden sie hell. Steht noch nichts, zeigt sie „…“.

### 3. Rem-Kreis in der App (außerhalb des Raums)

- Tippen öffnet den Raum, Ziehen verschiebt (wie v1.163.1).
- **Halten:**
  - Rem hört, und eine **Sprechblase neben dem Kreis** zeigt deine Worte live.
  - Loslassen schickt ab. Rem antwortet mit Stimme, und die Sprechblase zeigt ihre Worte mit.
  - Danach blendet die Blase nach 4 s aus.
- Ohne Halten ist das Mikro aus (Anti-Ziel).
- Rückfragen wie „Soll ich Ja drücken?“ beantwortet man wieder durch Halten.
- **Wörtliches Senden** zeigt eine kleine Leiste mit 3-s-Countdown und ✕ an der Sprechblase.

### 4. Rem überall (Android-Overlay)

- **Ort:** `RemOverlay` lebt im Prozess der Diktat-Bubble (`DictationBubbleService`).
  - Dieser Prozess hat Mikrofon-Rechte im Hintergrund, ohne React Native.
  - Er nutzt Recorder und Upload der Bubble wieder (`BubbleRecorder`, `DictationUploadK`).
- **Verbindung:** eigene WebSocket mit `?role=rem`.
  - Der Server hängt Rem-Hub und Listener daran.
  - Gedächtnis und Terminals sind dieselben wie im Raum.
  - Die Verbindung steht, solange die Blase sichtbar und der Bildschirm an ist.
- **Sichtbar:** wenn „Rem überall“ in den Einstellungen an ist und TMS **nicht** im Vordergrund ist. In der App übernimmt der Rem-Kreis.
- **Gesten:** wie der Rem-Kreis (Tippen = App mit Raum öffnen, Halten = sprechen, Ziehen = verschieben).
  - Zusätzlich wie bei der Diktat-Bubble: zum ✕-Ziel ziehen schläft 15 min.
  - Diktat-Bubble und Rem-Blase teilen sich das Mikro. Es nimmt immer nur eine auf.
- **Antwort:**
  - `rem:speech`-Stücke spielen der Reihe nach über MediaPlayer, mit Rückmeldung `rem:played`.
  - Die Sprechblase am Kreis zeigt den Text, der Kreis pulsiert mit Rems Lautstärke.
  - Freigabe-Rückfragen beantwortet man per Halten, das wörtliche Senden mit Countdown-Leiste und ✕.
- **Meldungen** (Terminal fertig/wartet) liest die Blase kurz vor. Ein Schalter „Meldungen vorlesen“ steht standardmäßig auf an.

### 5. Ins-Wort-fallen (Raum, letzte Phase)

- Rem hört auch, während sie spricht.
- Das braucht Echo-Unterdrückung: Aufnahme über `VOICE_COMMUNICATION` plus Android `AcousticEchoCanceler`. expo-av kann das nicht, also kommt ein nativer Recorder (der Bubble-Recorder als RN-Modul).
- **Auslösen:** Sprache ≥ 0,7 für ≥ 300 ms **und** Live-Text, der nicht Rems eigener Satz ist.
  - Dann gilt `rem:interrupt`: Das Handy stoppt den Ton, die Sitzung bricht ab.
  - Das Gedächtnis behält nur, was Rem bis dahin gesagt hat (gespielte Stücke).
- Ohne verlässliche Echo-Unterdrückung (Messung am Fold) bleibt Ins-Wort-fallen aus. Dann tippt man auf den Orb, wie bisher.

## Phasen und Lieferungen

1. **Mac-Zuhören**, ein reines Server-Update, Prüfstand mit echten Fold-Aufnahmen:
   - Silero-Sidecar, RemListener, `rem:partial`, `rem:ptt_end`.
   - Altes Handy-Verhalten funktioniert weiter: Das Handy streamt erst ab seinem Sprechbeginn, und `dictation:end` gilt als Ende.
2. **Raum:** durchgehender Strom, Live-Text, Halten am Orb. App-Release.
3. **Rem-Kreis in der App:** Halten, Sprechblase, Countdown-Leiste.
   - Vorher ein kurzes Klick-Mockup auf der echten App-Seite über Tailscale, mit Sprechblase und Leiste.
   - App-Release.
4. **Rem überall:** Overlay im Bubble-Prozess, Einstellungs-Schalter. App-Release.
5. **Ins-Wort-fallen:** nativer Recorder mit Echo-Unterdrückung, Messung am Fold. Erst danach einschalten.

## Messlatte (Prüfstand)

- E2E spielt echte Fold-Aufnahmen (`~/.tms-terminal/dictation-captures/*rem-*.wav`) über das Protokoll ein und prüft:
  - Satzende bei der echten Pause (17-s-Aufnahme: Ende ≤ 1 s nach dem ersten Satz).
  - Kein Start durch Rauschen.
  - Live-Text vor dem Satzende.
  - Endergebnis ≤ 0,8 s nach dem Satzende.
- Gedrückt halten: vom Loslassen bis zum Text ≤ 0,6 s.
- Gemessen wird außerdem die Zeit vom Satzende bis zu Rems erstem Ton (heute ~2,4 s ohne Werkzeug).

## Dem Bauenden überlassen

- Genaue Schwellen nach Messung am Prüfstand.
- Optik von Sprechblase und Countdown-Leiste (nach dem Mockup in Phase 3).
- Wie fest Stücke im Live-Text gebildet werden.

## Meine Entscheidungen (bitte prüfen)

- Der Sprach-Detektor läuft in einem eigenen Sidecar, nicht im Whisper-Prozess. Kosten: ein weiterer Python-Prozess (~300 MB RAM mit torch).
- Das Overlay lebt im Prozess der Diktat-Bubble. Es braucht dafür die aktivierte Bedienungshilfe, die schon für die Diktat-Bubble an ist.
- Außerhalb der App liest die Blase Meldungen standardmäßig vor (abschaltbar).
- Ins-Wort-fallen kommt zuletzt und nur nach Echo-Messung.

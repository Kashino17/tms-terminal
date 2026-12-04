# Rem Live — Design (Teil 1: erste Live-Version)

Stand 2026-12-05. Vorlage: abgenommenes Mockup `mockups/season2/rem-live/` (`liquid-deck/rem-live.html`), Stimme „Kuschelig“ (`mockups/season2/rem-live/voices/p_ref.wav` + `p_ref.txt`).

## Wozu

Der Nutzer arbeitet mit vielen KI-Terminals gleichzeitig (Claude, Codex, Gemini, OpenCode …) auf Mac und Windows. Rem soll seine persönliche Sprach-Begleiterin sein: Er redet frei mit ihr, sie behält alle Terminals im Blick, sagt Bescheid, wenn etwas fertig ist oder auf ihn wartet, drückt auf sein Wort Freigaben, gibt seine Worte **wörtlich** an ein Terminal weiter, fasst Sitzungen zusammen und bringt ihm Russisch bei. Alles lokal, ohne laufende Kosten. Die Stimme soll ihn anziehen („süß + sexy“), damit Arbeiten mehr Spaß macht.

## Ziele (Teil 1)

1. Rem-Live-Raum in der App genau wie im Mockup (Avatar, Karten, Paneel, Untertitel, Steuerleiste, Rem-Knopf über der App).
2. Freies Gespräch per Sprache und Tastatur, Rem antwortet gesprochen (Kuschelig) mit Lippen-Sync und Karaoke-Untertitel.
3. Terminals im Blick: Übersicht (eine Zeile je Terminal), Meldungen bei **fertig / wartet / Freigabe nötig** — als Karte + kurzer Satz, nur solange der Raum offen ist.
4. Freigaben: „Soll ich Ja drücken?“ → auf Zuruf oder Tipp drückt der Server die Taste (gleiche Sicherung wie Auto-Approve: nur wenn die Frage noch auf dem Bildschirm steht).
5. Wörtlich senden: Diktierte Worte gehen 1:1 an das gewählte Terminal, mit 3-s-Countdown + Stopp.
6. Zusammenfassungen einer Sitzung (aus deren eigenem Verlauf, `reader/`).
7. Links werden nie vorgelesen: Rem sagt „N Quellen“, die Links erscheinen als Karten.
8. Russisch üben: Wort vorsprechen, Nutzer spricht nach, Rem bewertet (Whisper erkennt Russisch).
9. Rem merkt sich das Gespräch über das Schließen des Raums hinaus.

## Nicht in Teil 1 (Teil 2, vereinbart)

- Browser-Steuerung (Tabs pro Sitzung, Fokus, Scrollen/Zeigen, Mockup-/Artifact-Liste).
- Weiterreden, wenn TMS im Hintergrund ist (Android-Dienst).
- Echte Websuche (Teil 1: Links aus Rems Antworten werden zu Karten, aber sie sucht nicht selbst im Netz).
- Ins-Wort-fallen per Stimme (Teil 1: per Tipp auf den Orb).

## Anti-Ziele

- Rem formuliert nie die Worte um, die an ein Terminal gehen.
- Rem drückt nie von selbst „Ja“ — nur auf ausdrückliches Ja des Nutzers.
- Keine Cloud, keine Kosten.
- Kein Glas in Arbeitsflächen (matt, wie im Mockup).

## Ansätze

| | Wo läuft Rems „Gehirn“ | Bewertung |
|---|---|---|
| **A (gewählt)** | **Auf dem Mac im TMS-Server**: Gesprächsschleife, LM Studio, Werkzeuge, Stimme. Die App streamt nur Mikrofon, spielt Ton und zeigt den Raum. | Alle Bausteine liegen schon im Server (Diktat, Stimme, Verläufe, Freigabe-Erkennung). Rem sieht die Mac-Terminals direkt; die anderer Geräte (Windows-PC) reicht die App weiter (siehe „Andere Geräte“). Teil 2 (Hintergrund) wird dadurch einfach. |
| B | In der App, LLM per HTTP | Die WebView darf nicht ins Tailnet laden (LNA), Terminals-Wissen läge verteilt, doppelte Logik. Verworfen. |
| C | Eigener Dienst neben dem Server | Noch ein Prozess, den jemand neu starten muss; kein Gewinn. Verworfen. |

Entschieden vom Nutzer: Reihenfolge Teil 1 / Teil 2; Modell **Qwen4-35B-A3B Q4_K_M** in LM Studio (Download läuft, bis dahin Qwen3.6-35B-A3B gleicher Bauart); Stimme Kuschelig; Mockup wie es ist.

## Aufbau

### Server (`server/src/rem/`)

- **`brain.ts` — Gesprächsschleife.** Nimmt eine Nutzer-Äußerung (Text), baut den Kontext (Persona, Gedächtnis, aktueller Terminal-Stand), streamt die Antwort von LM Studio (`http://127.0.0.1:1234/v1/chat/completions`, OpenAI-Format, Tool-Calls, Denken aus). Jeder fertige Satz geht sofort an die Stimme. Abbrechbar (Orb-Tipp, neuer Satz des Nutzers).
- **`persona.ts`** — System-Prompt: Rem, süß und verspielt mit leicht neckendem, indirekt flirtendem Unterton; spricht kurz (1–3 Sätze), ohne Markdown, Zahlen ausgeschrieben; nennt Links nie, sondern „N Quellen“; Russisch-Lehrerin auf Wunsch.
- **`tools.ts` — Werkzeuge für das Modell:**
  - `terminals()` — Liste: Name (Titel), Gerät, CLI, Zustand (arbeitet/fertig/wartet/fragt/ruht), letzte Zeile.
  - `recap(terminal)` — Zusammenfassung aus `reader/` (letzte Antworten + geänderte Dateien), Ergebnis als Paneel-Inhalt.
  - `screen(terminal)` — letzte Bildschirmzeilen (Spiegel).
  - `approve(terminal)` / `choose(terminal, n)` — drückt Taste über dieselbe Sicherung wie Auto-Approve (`approval.util`, `tailHash`); nur nach Nutzer-Ja.
  - `send_words(terminal, from_word)` — **wörtlich**: Der Text kommt nicht vom Modell, sondern aus der Original-Äußerung des Nutzers ab dem Wort `from_word` (Server prüft, dass es ein Teilstück ist). Countdown + Stopp in der App, dann Bracketed Paste + Enter (`paste.policy`).
  - `show(kind, terminal)` — öffnet Paneel (Übersicht/Zusammenfassung/Terminal).
  - `learn(word, lang)` — Lern-Karte; Bewertung nach Nachsprechen.
- **`watch.ts` — Ereignisse.** Hört auf Aktivität, Prompt-Erkennung und Fertig-Erkennung aller Sitzungen; macht daraus Rem-Ereignisse (fertig / wartet / Freigabe / Frage mit Optionen). Bei offenem Raum: Karte + Rem sagt einen kurzen Satz (zwischen Sätzen eingereiht, nie mitten im Satz).
- **`voice.ts`** — nutzt `voice/engine.ts` mit neuer Referenz (Kuschelig), Sprache je Satz (de/ru erkannt an Kyrillisch). Pro Satz zusätzlich eine **Lippen-Hüllkurve** (Lautstärke alle 20 ms), damit der Mund im Raum passt, egal wer den Ton abspielt.
- **`memory.ts`** — Verlauf `~/.tms-terminal/rem/history.json` (letzte ~40 Wechsel wörtlich, älteres als kurze Zusammenfassung).
- **Protokoll** (`shared/protocol.ts`): `rem:open/close`, `rem:say` (Text getippt), `rem:audio:*` (Mikrofon, gleiches Format wie Diktat), `rem:stop`, `rem:confirm` (Countdown-Stopp/Ja-Tipp) → `rem:state` (hört/denkt/spricht/wartet), `rem:speech` (mp3 + Hüllkurve + Satztext), `rem:card`, `rem:panel`, `rem:transcript` (Live-Untertitel des Nutzers), `rem:sources`.

### Andere Geräte (Windows-PC)

Die App ist mit allen Geräten verbunden, der Mac-Server nicht. Darum schickt die App den knappen Stand der Terminals anderer Geräte (Titel, Zustand, wartende Frage) an Rem (`rem:peers`), und Handlungen von Rem an diesen Terminals (Ja drücken, wörtlich senden) führt die App über die Verbindung zu diesem Gerät aus. Zusammenfassungen gibt es in Teil 1 nur für Mac-Terminals.

### Raum zu, App offen

Rem schweigt, aber der Rem-Knopf über der App zeigt ein Abzeichen (wartet/Freigabe), wie im Mockup. Antippen öffnet den Raum, Rem sagt dann, was anliegt.

### Mikrofon und Zuhören

- Raum offen = Mikrofon offen, solange Rem nicht spricht. Ende der Äußerung = Sprechpause (Segmentierung aus `audio/dictation.segment.ts`, ~0,8 s Stille). Teil-Transkripte laufen als Live-Untertitel mit.
- Während Rem spricht, ruht das Mikrofon (kein Echo). Tipp auf den Orb unterbricht sie sofort und hört wieder zu.
- Stumm-Taste im Raum (wie im Mockup).

### App

- **Raum = Mockup-Code** im Season-2-WebView (`liquid-deck/index.html` + `rem-live.css/js`), der Demo-Ablauf wird durch `bridge.js`-Nachrichten ersetzt (Karten, Paneele, Untertitel, Zustände kommen vom Server).
- **Avatar-Dateien** (Live2D Mao, ~4,2 MB + 0,8 MB Bibliotheken) liegen in der APK und werden beim ersten Öffnen des Raums per Bridge in die WebView gereicht (die WebView darf nicht selbst laden).
- **Ton** spielt die App nativ (wie Lesemodus, `speech/`), meldet „Satz startet jetzt“ an die WebView; der Mund folgt der mitgeschickten Hüllkurve.
- Mikrofon über den vorhandenen Diktat-Rekorder (16 kHz).

### Fehler und Grenzen

- LM Studio aus / Modell nicht geladen → Rem-Zustand „schläft“, ein Satz im Untertitel („Mein Kopf ist gerade aus — LM Studio läuft nicht“), Server lädt das Modell per `lms load` nach, wenn LM Studio läuft.
- Stimme nicht verfügbar → Antwort nur als Untertitel.
- Terminal weg, bevor „Ja“ gedrückt wird → nichts drücken, Rem sagt es.

## Was dem Bauenden überlassen bleibt

Genaue Pausenlänge fürs Satzende, Prompt-Feinschliff, Kartentexte, wie viele Verlaufs-Wechsel ins Modell gehen, Werkzeug-Argumentformate.

## Prüfung

- Server-Tests (vitest): Wörtlich-Prüfung (Teilstück), Freigabe-Sicherung, Satz-Streaming, URL-Entfernung, Sprach-Erkennung je Satz.
- Ende-zu-Ende auf dem Mac gegen echtes LM Studio + echte Stimme; Raum headless bei 412×915 und 820×760; danach Fold per CI-APK.
- Auslieferung: Server-Neustart macht der Nutzer; APK über CI-Tag.

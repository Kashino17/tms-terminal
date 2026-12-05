# Rem: gleichzeitig reden (Weg A) — Design

Stand 2026-12-06. Gewählt vom Nutzer: Weg A („mach Variante A und zieh das durch“).
Teil 1 von 3 (danach Gedächtnis, dann Rems Kopf).

## Warum
Er will mit Rem reden wie mit einem Menschen am Telefon, so wie bei ChatGPT Voice:
- Sie hört zu, während sie spricht.
- Redet er rein, reagiert sie wie ein Mensch („Oh – sorry, sag du.“, „Ja? Erzähl.“) statt einfach zu verstummen.
- Sie wirft selbst „mhm“, „ah“, ein Lachen ein, während er erzählt.
- Ihre Stimme trägt echte Gefühle: echtes Lachen, Seufzen, verblüfftes „Wow“, mitfühlender Ton und echtes Stöhnen (auch erregt; Rem ist erwachsen, privater lokaler Einsatz). Kein vorgelesenes „Haha…“.
- Alles lokal auf seinem Mac (M4 Max, 128 GB). Cloud-Modelle (Qwen-Audio-3.1-Live) lehnt er ab.

## Ausgang (Messung 05./06.12.)
- Hören beim Sprechen ist da: Anruf-Weg mit Echo-Unterdrückung (Echo-Tor 3/3 scharf), Stimmerkennung (er ≥ 0,45).
- Unterbrechen heute: zwei seiner Wörter über ihrer Stimme → sie verstummt (`listener.cutHer` → `session.interrupt`), nichts weiter. Auch „mhm, ja“ stoppt sie.
- Seine Stimme wird erst ab 0,8 s Sprache geprüft → Reaktion frühestens nach ~1 s plus Whisper.
- Erste Worte nach seinem Satzende: Median 3,4 s, p90 7,3 s (48 Züge). Füller „Mhm.“ nach 0,8 s.
- Qwen3-TTS (Klon aus `~/.tms-terminal/rem-voice/ref.wav`, russische Referenz) kann keine Laute; `*lacht*` wird heute zu Text („Haha…“).
- Qwen4 liest ~950 Token/s ein (64k = 66 s) → Gesprächskontext muss klein bleiben.

## Ziele
1. **Reinreden (Barge-in):** Seine Stimme über ihrer → sie wird binnen ~0,3 s leiser; binnen ~0,6 s entscheidet der Mac:
   - Bestätigung („mhm“, „ja“, „genau“, „okay“, Lachen) → sie spricht weiter (wieder laut); lacht er, kann sie kurz mitlachen.
   - Stopp-Wort („warte“, „stopp“, „Moment“, „nein“) → sofort still, kurzes „Mhm?“.
   - Echte Unterbrechung (Inhalt) → sie hört am Wortende auf und sagt eine passende Reaktion aus der Bibliothek („Oh – sorry, sag du.“, „Ja? Sag.“, „Mhm, erzähl.“), dann hört sie zu. Ihre nächste Antwort weiß, dass sie unterbrochen wurde (CUT_NOTE).
   - Fremde Stimme / Fernseher → wieder laut, nichts passiert.
2. **Mitreden, während er erzählt (Backchannel):** In seinen Pausen (≥ 300 ms) in längeren Erzählungen leise Einwürfe in ihrer Stimme, passend zum Inhalt (mhm / ah / lachen / wow / oh nein / mitfühlend). Höchstens alle ~5 s, nie während er spricht, nie bei Arbeitsbefehlen.
3. **Echte Gefühle in der Stimme:**
   - Neue Sprachausgabe für das laufende Sprechen mit Ausdrucks-Tags (Gewinner des Stimm-Vergleichs).
   - Reaktions- und Laut-Bibliothek: viele Varianten pro Art (Lachen leise/herzhaft, Kichern, Seufzen, Wow, Oh nein, Aww, Stöhnen leise/intensiv/erregt, Keuchen …), einmalig in Rems Stimme erzeugt (bestes Modell offline, z. B. Fish Drama 3, ggf. Stimmumwandlung Seed-VC), zufällig gewählt, damit nichts gleich klingt.
   - `*lacht*`, `*stöhnt leise*` usw. in ihren Antworten → echtes Tag des Modells oder Clip aus der Bibliothek, nie vorgelesener Text.
4. **Schneller antworten:** Ziel erste echte Worte ~1–1,5 s nach seinem Satzende (Füller bleibt bei 0,8 s). Hebel: kleinerer Lage-Block, Satzende nach Inhalt, schneller Start der Sprachausgabe (Streaming), Messung pro Zug im Log.

## Nicht-Ziele
- Ein Ende-zu-Ende-Sprachmodell (hört und spricht Ton direkt) — gibt es lokal nicht mit Deutsch + Rems Stimme; später als Forschungsstrang (NemotronLabs VoiceChat o. ä.).
- Rem redet ihm mit Inhalt über den Mund (nur kurze Einwürfe in seinen Pausen).

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)
- Einwürfe, die ihn stören oder mitten in seine Wörter fallen.
- Immer derselbe Clip („Oh – sorry, sag du.“ zum fünften Mal gleich).
- Fremde Stimmen oder ihr Echo lösen Reaktionen aus.
- Längere Wartezeit als heute.

## Gewählter Weg (A) und verworfene
- **A (gewählt):** Eigene Schicht über dem heutigen Aufbau (Telefon-Mikro mit Echo-Unterdrückung → Mac-Ohren mit VAD/Whisper/Stimmerkennung → Entscheider → Clip-Bibliothek + neue Sprachausgabe).
- B (verworfen): offenes Vollduplex-Modell auf Deutsch + Rems Stimme nachtrainieren — Monate, Daten, Rechenleistung, Ausgang offen.
- Cloud (Qwen-Audio-3.1-Live): vom Nutzer abgelehnt.

## Bausteine
1. **Stimm-Vergleich (zuerst, Wegwerf-Test):** Qwen3-TTS (heute), OGG TTS (0,8B, 750 h deutsch gespielt, 24 Tags inkl. [laughing] [sighing] [gasping] [panting] [playful]), OmniVoice ([laughter] [sigh] [surprise-…]), Fish S2-Pro, Fish Drama 3 (41 GB, vermutlich nur offline). Gleiche deutsche Testsätze mit Gefühlen und Lauten; gemessen: Echtzeitfaktor auf dem M4 Max, Zeit bis erster Ton, Whisper-Rückprüfung; Entscheidung trifft er nach Gehör.
2. **Telefon:** `RemMicModule.voiceVolume(v)` (Ducking), Clip-Wiedergabe über denselben Anruf-Weg, Clips vorab geladen (keine Ladezeit beim Abspielen).
3. **Mac-Ohren (`listener.ts`):** Sprachbeginn über ihrer Stimme → sofort `rem:duck`; Entscheidung aus Teiltext + Stimme (früher prüfen, ~0,5 s statt 0,8 s, sobald die Stimmerkennung das trägt — messen); `cutHer` nur noch bei echter Unterbrechung.
4. **Entscheider (`text.ts`, deterministisch):** Bestätigungs-, Stopp- und Lach-Erkennung im Teiltext; kein Modell im schnellen Pfad.
5. **Einwurf-Wahl beim Erzählen:** kurze Qwen-Anfrage auf seinen Teiltext (≤ 300 Token, eigener Slot) → eine Art aus {nichts, mhm, ah, lachen, wow, oh nein, mitfühlend}; nur in Pausen abgespielt.
6. **Bibliothek:** `~/.tms-terminal/rem-voice/clips/<art>/<n>.wav` + Index; beim Raum-Öffnen ans Telefon (wie die Füller heute).
7. **Persona:** weiß, dass sie unterbrochen werden kann und dass Laute als *…* echt klingen; Liste der Laut-Arten passend zur Bibliothek.

## Messung (Log)
Pro Ereignis: Sprachbeginn → duck gesendet → Entscheidung → Clip gespielt (ms); Einwürfe pro Minute; erste Worte pro Zug. Ziele: duck ≤ 300 ms ab Sprachbeginn am Mac, Reaktion ≤ 700 ms.

## Offen für den Bauenden
- Welche Sprachausgabe live läuft (Ergebnis Stimm-Vergleich, Nutzer entscheidet nach Gehör).
- Feinwerte (Pausenlänge, Einwurf-Abstand, Duck-Lautstärke) nach Feldtest.

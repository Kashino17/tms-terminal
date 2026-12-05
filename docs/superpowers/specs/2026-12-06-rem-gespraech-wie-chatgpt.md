# Rem: Gespräch wie ChatGPT Voice + echter Arbeitsteil

Stand 2026-12-06. Grundlage: Analyse vom 05.12. (Mac-Log 1.639 Rem-Zeilen, LM-Studio-Log 398 Anfragen).

## Ziel (Nutzer, wörtlich zusammengefasst)
- Frei reden, mit der Stimme unterbrechen können, flüssig wie ChatGPT Voice.
- Nur seine Stimme zählt; Hintergrund und andere Leute nicht, auch wenn er mit jemandem redet.
- Menschlich: „hm“, „ah okay“, „ja, sag ruhig“ — sie hält das Gespräch am Laufen, lässt sich unterbrechen.
- Arbeit: sieht die Terminals wirklich, kennt den Stand, fasst zusammen, zeigt an, was sie ankündigt.
- Später: Harness, mit dem sie alles kann, was er kann, und mitdenkt.

## Messwerte 05.12. (Ausgang)
- Satzende → erster Ton: Median 3 s, p90 6 s.
- 89× Prompt komplett neu gelesen, Ø 2,4 s (Uhrzeit/Terminals im System-Text vor dem Verlauf).
- Echo-Unterdrückung am Fold: 0/60 → Mikro aus, solange sie denkt und spricht.
- 337 angefangene Sätze verworfen, 117 Einwürfe über ihrer Stimme nie beantwortet.
- Werkzeug bei 21 von 82 Sätzen; „ich zeig's dir“ ohne Anzeige; Overlay ignoriert Paneele/Karten.
- LM Studio: 4 Slots, je 10k Kontext, kv_unified → Nebenanfragen verdrängen den Hauptspeicher nicht.

## Phasen

### 1 — Schnell und sehend (Server)
- Prompt-Cache: System-Text statisch; Uhrzeit + Terminals + Lagebild als Kontext vor seinen Satz.
- Modell sieht die letzten 12 Nachrichten (gespeichert bleiben 40).
- Lagebild: pro Terminal 1–2 Sätze „was zuletzt passiert ist / was ansteht“, im Hintergrund erzeugt,
  wenn sich der Bildschirm geändert hat und 3 s ruhig ist; Cache pro Bildschirm-Version; nur bei offenem Raum.
- „Zeig mir …“ erkennt der Server (Paneel), nicht das Modell.
- Messung im Log: Satzende → erster Ton pro Zug.

### 2 — Gespräch statt Funkgerät (Server + App)
- Mikro bleibt an, während sie denkt; redet er weiter, bevor sie spricht: Satz zusammenführen, Zug neu.
- Satzende nach Inhalt: unvollständig („und“, „ähm“, Komma) → länger warten.
- Sofort-Laut beim Satzende („Hm…“, „Ah, okay.“, „Mhm.“) aus vorgerenderten Clips ihrer Stimme —
  überbrückt die Denkzeit; das Modell weiß, was schon gesagt ist.
- Unterbrochen: sie verstummt, sagt kurz „Ja? Sag ruhig.“ / „Okay, sag.“ und hört zu.
- Charakter: gesprochene Umgangssprache, kurze Reaktionen, Rückfragen.

### 3 — Ins-Wort-fallen (App, Android nativ)
- Ihre Stimme über den Telefonie-Weg (USAGE_VOICE_COMMUNICATION, MODE_IN_COMMUNICATION),
  Aufnahme VOICE_COMMUNICATION + AcousticEchoCanceler — wie ChatGPT/WhatsApp-Anrufe.
  Gilt für Raum (heute expo-av) und Overlay (RemPlayer).
- Echo-Tor wird scharf → Mikro bleibt auch beim Sprechen an.

### 4 — Nur seine Stimme (Mac)
- Sprecher-Erkennung (Embedding-Modell, lokal) im Sidecar; Stimmprofil aus seinen Diktat-Aufnahmen,
  nachlernend aus bestätigten Gesprächen.
- Abschnitte mit fremder Stimme: nicht transkribiert, unterbrechen sie nicht, werden nicht beantwortet.
- Ergänzt die Inhaltsprüfung „spricht mit jemand anderem“ (v1.171.0).

### 5 — Harness (eigener Plan)
- TMS-Werkzeugkasten (MCP): Terminals lesen/schreiben/anlegen, Freigaben, in der App anzeigen, Dateien, git, Web.
- „Rems Kopf“: Agent im eigenen sichtbaren Terminal für Denken, Brainstorm, Übersichten, Erledigen;
  Rem gibt ab („Ich setz mich dran“) und fasst das Ergebnis in ihrer Stimme zusammen.

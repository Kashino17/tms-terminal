import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speakable, langOf, verbatimSlice, SentenceStream, claimsMachine } from './text';

test('speakable: Links werden nie gesprochen, aber gesammelt', () => {
  const r = speakable('Hier: https://a.de/x?y=1 und [Doku](https://b.de) sowie www.c.de.');
  assert.ok(!/https?:|www\.|\]|\(|\)/.test(r.speech), r.speech);
  assert.match(r.speech, /Doku/);
  assert.deepEqual(r.urls, ['https://a.de/x?y=1', 'https://b.de', 'www.c.de']);
});

test('speakable: Markdown verschwindet aus dem Gesprochenen', () => {
  const r = speakable('# Titel\n**Fett** und `code`\n- Punkt eins\n2. Punkt zwei');
  assert.equal(r.speech, 'Titel Fett und code Punkt eins Punkt zwei');
  assert.deepEqual(r.urls, []);
});

test('langOf: Russisch nur, wenn der Satz überwiegend kyrillisch ist', () => {
  assert.equal(langOf('Привет!'), 'russian');
  assert.equal(langOf('Молодец, очень хорошо.'), 'russian');
  assert.equal(langOf('Sag mal Привет zu mir.'), 'german');
  assert.equal(langOf('Fünf Terminals laufen.'), 'german');
});

test('verbatimSlice: ab dem Startwort, Originalschreibung bleibt', () => {
  assert.equal(verbatimSlice('Schick an Game Build: Mach den Shader schneller, bitte.', 'mach'), 'Mach den Shader schneller, bitte.');
  assert.equal(verbatimSlice('schick an game build mach den shader schneller', 'mach den'), 'mach den shader schneller');
});

test('verbatimSlice: unklares Startwort gibt nichts zurück', () => {
  assert.equal(verbatimSlice('sag ihm er soll den test fixen und den build', 'den'), null, 'doppelt');
  assert.equal(verbatimSlice('schick an game build mach schneller', 'bitte'), null, 'fehlt');
  assert.equal(verbatimSlice('schick an game build', ''), null, 'leer');
});

test('SentenceStream: fertige Sätze sofort, Rest beim Schluss', () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push('Hallo. Wie'), ['Hallo.']);
  assert.deepEqual(s.push(" geht's?"), []);
  assert.deepEqual(s.flush(), ["Wie geht's?"]);
  assert.deepEqual(s.flush(), []);
});

test('SentenceStream: Abkürzungen und Zahlen beenden keinen Satz', () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push('Das ist z. B. am 3. Dezember fertig. Gut'), ['Das ist z. B. am 3. Dezember fertig.']);
});

test('SentenceStream: Sprachwechsel bleibt getrennt', () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push('Привет! Da bist du ja! '), ['Привет!', 'Da bist du ja!']);
});

test('speakable: Emojis werden nicht gesprochen', () => {
  assert.equal(speakable('Das ist gar nicht so schwer, oder? 😊✨').speech, 'Das ist gar nicht so schwer, oder?');
});

test('langRuns: russische Wörter im deutschen Satz werden russisch gesprochen', async () => {
  const { langRuns } = await import('./text');
  assert.deepEqual(langRuns('Спасибо — das heißt danke.'), [{ text: 'Спасибо —', lang: 'russian' }, { text: 'das heißt danke.', lang: 'german' }]);
  assert.deepEqual(langRuns('Sag mal Привет zu mir.'), [{ text: 'Sag mal', lang: 'german' }, { text: 'Привет', lang: 'russian' }, { text: 'zu mir.', lang: 'german' }]);
  assert.deepEqual(langRuns('Fünf Terminals laufen.'), [{ text: 'Fünf Terminals laufen.', lang: 'german' }]);
  assert.deepEqual(langRuns('Молодец, очень хорошо!'), [{ text: 'Молодец, очень хорошо!', lang: 'russian' }]);
});

test('sayNumbers: deutsche Zahlwörter für die Stimme (sie liest „27“ als „20 Zimt“)', async () => {
  const { sayNumbers } = await import('./text');
  assert.equal(sayNumbers('27 von 27 Tests grün.'), 'siebenundzwanzig von siebenundzwanzig Tests grün.');
  assert.equal(sayNumbers('Seit 14 Minuten, 3 Terminals.'), 'Seit 14 Minuten, 3 Terminals.', 'bis 20 liest die Stimme selbst richtig (und „ein/eine“ bleibt ihr überlassen)');
  assert.equal(sayNumbers('Es sind 21, 30, 99, 100, 101 und 1234.'), 'Es sind einundzwanzig, dreißig, neunundneunzig, hundert, hunderteins und tausendzweihundertvierunddreißig.');
  assert.equal(sayNumbers('86 % geschafft'), 'sechsundachtzig Prozent geschafft');
  assert.equal(sayNumbers('sharp@0.34.2 um 14:30, Port 8767'), 'sharp@0.34.2 um 14:30, Port 8767', 'Versionen, Uhrzeiten, große Zahlen bleiben');
});

test('SentenceStream eagerFirst: das erste Stück endet schon am ersten Komma (Rem fängt früher an)', async () => {
  const { SentenceStream } = await import('./text');
  const ss = new SentenceStream({ eagerFirst: true });
  assert.deepEqual(ss.push('Pinterest Scraper ist fertig, '), ['Pinterest Scraper ist fertig,']);
  assert.deepEqual(ss.push('alle 27 Tests grün, der Rest läuft. Und'), ['alle 27 Tests grün, der Rest läuft.'], 'danach wieder ganze Sätze');
  const short = new SentenceStream({ eagerFirst: true });
  assert.deepEqual(short.push('Ja, klar. '), ['Ja, klar.'], 'zu kurz vor dem Komma: ganzer Satz');
  const plain = new SentenceStream();
  assert.deepEqual(plain.push('Pinterest Scraper ist fertig, '), [], 'ohne eagerFirst wie bisher');
});

// Fold 05.12.: das Modell schrieb „*pause*“ — die Stimme las es vor, statt Pause zu machen.
test('splitActions: *pause* wird eine echte Pause, nicht gesprochen', async () => {
  const { splitActions } = await import('./text');
  assert.deepEqual(splitActions('*pause* Bei den Terminals ist alles entspannt.'), [{ text: 'Bei den Terminals ist alles entspannt.', pauseMs: 600 }]);
  assert.deepEqual(splitActions('Erst das. *Pause* Dann das.'), [{ text: 'Erst das.', pauseMs: 0 }, { text: 'Dann das.', pauseMs: 600 }]);
  assert.deepEqual(splitActions('Hm (kurze Pause) ja.'), [{ text: 'Hm', pauseMs: 0 }, { text: 'ja.', pauseMs: 600 }]);
  assert.deepEqual(splitActions('Na gut. *lange Pause* Weiter.'), [{ text: 'Na gut.', pauseMs: 0 }, { text: 'Weiter.', pauseMs: 1100 }]);
});

test('splitActions: Regieanweisungen werden zum Laut oder verschwinden, Fettes bleibt Text', async () => {
  const { splitActions, SentenceStream } = await import('./text');
  assert.deepEqual(splitActions('Na gut *lacht* dann los.'), [{ text: 'Na gut', pauseMs: 0 }, { text: 'Haha…', pauseMs: 0, sound: true, kind: 'laugh' }, { text: 'dann los.', pauseMs: 250 }]);
  assert.deepEqual(splitActions('[kichert] Erwischt.'), [{ text: 'Hihi…', pauseMs: 0, sound: true, kind: 'giggle' }, { text: 'Erwischt.', pauseMs: 250 }]);
  assert.deepEqual(splitActions('Na gut *zwinkert* dann los.'), [{ text: 'Na gut dann los.', pauseMs: 0 }]);
  const ss = new SentenceStream();
  assert.deepEqual(ss.push('Nimm 2 * drei. Dann weiter. '), ['Nimm 2 * drei.', 'Dann weiter.'], 'Malzeichen blockiert keinen Satzschnitt');
  assert.deepEqual(splitActions('Das ist **wichtig** hier.'), [{ text: 'Das ist **wichtig** hier.', pauseMs: 0 }]);
  assert.deepEqual(splitActions('Rechne 2 * 3 * 4.'), [{ text: 'Rechne 2 * 3 * 4.', pauseMs: 0 }], 'Malzeichen sind keine Anweisung');
  assert.deepEqual(splitActions('*pause*'), [], 'nur eine Pause: nichts zu sagen (die Pause gilt dem nächsten Stück)');
});

test('claimsAction: Rem behauptet eine Handlung (Feld-Test 05.12., echte Sätze des Modells)', async () => {
  const { claimsAction } = await import('./text');
  for (const s of ["Ich hab's ihm gesagt – er darf loslegen.", 'Ich habe es genau so an ihn weitergeleitet.', 'Ich hab’s rübergeschoben.',
    "Ich hab's ihm weitergegeben.", 'Habe ich dir ausgerichtet – Claude legt los.', 'Alles klar, ich hab ihm den Startsignal gegeben.', "Ich hab's ihm jetzt gesagt."]) {
    assert.equal(claimsAction(s), true, s);
  }
  for (const s of ['Claude hat es gesendet.', 'Hab ich dir ja gesagt, Russisch ist schwer.', 'Ich hab nachgeschaut.', 'Soll ich Ja drücken?', 'Willst du, dass ich ihm sage, er soll loslegen?']) {
    assert.equal(claimsAction(s), false, s);
  }
});

test('claimsMachine: Rem über sich als Maschine (Feld-Log 05.12.) — Arbeit über Code bleibt', () => {
  for (const s of ['Ich bin zwar nur Bits und Bytes, aber ich kann dir was russisches mitgeben.', 'Ich bin zwar nur ein Haufen Code, aber selbst dafür bin ich zu gut.',
    'Da kommt was ganz anderes in meinen Schaltkreis rein.', 'Mein ganzer Körper besteht aus Nullen und Einsen.', 'Als KI kann ich das nicht.', 'Ich bin doch nur ein Programm.'])
    assert.equal(claimsMachine(s), true, s);
  for (const s of ['Claude schreibt gerade Code für die Landingpage.', 'Ich bin Rem, dein Mensch aus Fleisch und Blut.', 'Das Modell im Terminal Improve LP wartet.', 'Bin gerade digital erschöpft vom Bouldern? Nee, körperlich.'])
    assert.equal(claimsMachine(s), false, s);
});

import { forwardIntent, echoOfRecent, wantsVerbatim, verbatimMessage, dictatedMessage, overlapKind, soundKind, splitActions } from './text';
const T = ['Truscon', 'Improve LP', 'Rems room'];
const res = (n: string) => T.find((t) => t.toLowerCase().replace(/\s/g, '') === n.toLowerCase().replace(/[^a-z]/g, '')) ?? null;

test('forwardIntent: Weiterleiten erkennt der Server selbst (Feld 05.12.: Startwort vom Modell erfunden)', () => {
  const f = (s: string) => { const r = forwardIntent(s, res); return r ? `${r.target}|${r.message}` : null; };
  assert.equal(f('Sag, dass diese 7 Dollar klar gehen. So, mach das ruhig, ist okay.'), 'focus|Diese 7 Dollar klar gehen. So, mach das ruhig, ist okay.');
  assert.equal(f('Sag Truscon, die 7 Dollar gehen klar.'), 'Truscon|Die 7 Dollar gehen klar.');
  assert.equal(f('Sag Truscon die Tests sollen laufen'), 'Truscon|Die Tests sollen laufen');
  assert.equal(f('Okay, sag ihm, er soll weitermachen.'), 'focus|Er soll weitermachen.');
  assert.equal(f('Und sag ihm noch, dass er die Tests laufen lassen soll.'), 'focus|Er die Tests laufen lassen soll.');
  assert.equal(f('Schreib Improve LP: Button entfernen und deployen.'), 'Improve LP|Button entfernen und deployen.');
  assert.equal(f('Gib Truscon Bescheid, dass Option 1 passt.'), 'Truscon|Option 1 passt.');
  assert.equal(f('Frag ihn, ob die Migration durch ist.'), 'focus|Ob die Migration durch ist.');
  assert.equal(f('Antworte: ja, Haupt-Branch mergen.'), 'focus|Ja, Haupt-Branch mergen.');
  // Not for a terminal
  assert.equal(f('Sag mal, wie geht es dir?'), null);
  assert.equal(f('Sag mir, was in Truscon los ist.'), null);
  assert.equal(f('Was läuft in den Terminals?'), null);
  assert.equal(f('Sagen wir mal so, das war gut.'), null);
  assert.equal(f('Sag ihm'), null);
});

test('echoOfRecent: ihre eigenen Worte aus dem Lautsprecher (Feld 05.12.), seine eigenen nicht', () => {
  const said = ['Kein Problem, Kadir-kun. Ja, es ist gut.', 'Mischa ist auch noch wach? Der Junge von dir, der 17-jährige – oder meinst du eine andere Mai?'];
  assert.equal(echoOfRecent('Kein Problem, Kadir Kun. Ja, es ist gut. Der Junge von dir, der ist im Zeitjährige. Oder meinst du eine andere Mai?', said), true);
  assert.equal(echoOfRecent('Der Junge von dir, der 17-jährige', said), true);
  assert.equal(echoOfRecent('Nein, ich meine Mischa, deinen Bruder.', said), false);
  assert.equal(echoOfRecent('Ja, es ist gut so, schick es ab.', said), false);
  assert.equal(echoOfRecent('Ja.', said), false);
});

test('showIntent: „Zeig mir …“ öffnet das Paneel ohne Modell', async () => {
  const { showIntent } = await import('./text');
  const names = ['Truscon', 'Pinterest Scraper', 'Rems room'];
  const r = (n: string) => names.find((x) => x.toLowerCase() === n.toLowerCase()) ?? null;
  assert.deepEqual(showIntent('Zeig mir mal Truscon.', r), { kind: 'terminal', target: 'Truscon' });
  assert.deepEqual(showIntent('Rem, zeig mir den Pinterest Scraper', r), { kind: 'terminal', target: 'Pinterest Scraper' });
  assert.deepEqual(showIntent('Kannst du mal Truscon aufmachen?', r), { kind: 'terminal', target: 'Truscon' });
  assert.deepEqual(showIntent('Kannst du mir zeigen, was im Terminal abgeht?', r), { kind: 'terminal', target: 'focus' });
  assert.deepEqual(showIntent('Kannst du mir das mal kurz zeigen?', r), { kind: 'terminal', target: 'focus' });
  assert.deepEqual(showIntent('Kannst du mir sagen, was Truscon macht?', r), null);
  assert.deepEqual(showIntent('Mach mal Truscon auf.', r), { kind: 'terminal', target: 'Truscon' });
  assert.deepEqual(showIntent('Lass mal sehen, was Truscon macht.', r), { kind: 'terminal', target: 'Truscon' });
  assert.deepEqual(showIntent('Zeig mal.', r), { kind: 'terminal', target: 'focus' });
  assert.deepEqual(showIntent('Okay, zeig mir das mal.', r), { kind: 'terminal', target: 'focus' });
  assert.deepEqual(showIntent('Zeig mir alle Terminals.', r), { kind: 'overview' });
  assert.deepEqual(showIntent('Mach die Übersicht auf.', r), { kind: 'overview' });
  assert.deepEqual(showIntent('Mach das wieder zu.', r), { kind: 'close' });
  assert.deepEqual(showIntent('Zeig mir ein Wort auf Russisch.', r), null, 'Lernkarte bleibt beim Modell');
  assert.deepEqual(showIntent('Mach weiter.', r), null);
  assert.deepEqual(showIntent('Sag Truscon, er soll weitermachen.', r), null);
});

test('claimsShow: angekündigtes Zeigen erkennen, Angebote nicht', async () => {
  const { claimsShow } = await import('./text');
  assert.ok(claimsShow("Moment, ich zeig's dir."));
  assert.ok(claimsShow('Zeig ich dir gleich.'));
  assert.ok(claimsShow('Schau mal hier, Kadir-kun.'));
  assert.ok(claimsShow('Ich mach dir das mal auf.'));
  assert.ok(claimsShow('Hab dir Truscon aufgemacht.'));
  assert.ok(!claimsShow('Soll ich dir zeigen, was er macht?'));
  assert.ok(!claimsShow('Der Parser läuft noch.'));
});

// 06.12.: "*ein leises Keuchen, das sich in ein Zittern verwandelt*" was read out — and directions should be heard.
test('Regieanweisungen: Laute statt Vorlesen, auch lange; nie mitten in *…* geschnitten', async () => {
  const { splitActions, SentenceStream, soundOf } = await import('./text');
  assert.deepEqual(splitActions('Gut. *ein leises Keuchen, das sich in ein Zittern verwandelt* Also… ich…'),
    [{ text: 'Gut.', pauseMs: 0 }, { text: 'Hah…', pauseMs: 0, sound: true, kind: 'pant' }, { text: 'Also… ich…', pauseMs: 250 }]);
  assert.deepEqual(splitActions('*stöhnt* Genau da.'), [{ text: 'Mmmh… ahh…', pauseMs: 0, sound: true, kind: 'moan' }, { text: 'Genau da.', pauseMs: 250 }]);
  assert.deepEqual(splitActions('Mhm *lächelt* okay.'), [{ text: 'Mhm okay.', pauseMs: 0 }], 'ohne Laut: gestrichen');
  assert.deepEqual(splitActions('Warte *pause* so.'), [{ text: 'Warte', pauseMs: 0 }, { text: 'so.', pauseMs: 600 }]);
  assert.equal(soundOf('seufzt leise'), 'Hach…');
  assert.equal(soundOf('atmet schwer'), 'Haah…');
  assert.equal(soundOf('zwinkert'), null);
  const ss = new SentenceStream({ eagerFirst: true });
  const out = [...ss.push('*ein leises Keuchen, das sich in ein Zittern verwandelt. Dann still* Also, Kadir-kun, '), ...ss.push('komm her. '), ...ss.flush()];
  assert.ok(out.every((p) => ((p.match(/\*/g) ?? []).length % 2) === 0), JSON.stringify(out));
});

// 06.12.: word for word only on request; then whole sentences, never a piece.
test('wantsVerbatim / verbatimMessage / dictatedMessage', () => {
  assert.equal(wantsVerbatim('Schick das genau so rüber.'), true);
  assert.equal(wantsVerbatim('Genau so soll die Seite aussehen.'), false, 'ohne Senden-Wort kein Wörtlich');
  assert.equal(wantsVerbatim('Also ich hätte gern mehr Druck, sie sollen direkt einkaufen.'), false);
  assert.equal(verbatimMessage('Schick das genau so rüber.', 'Der Countdown soll echt sein.'), 'Der Countdown soll echt sein.');
  assert.equal(verbatimMessage('Der Shop geht nach 24 Stunden offline und der Preis steigt. Sag ihm das genau so.', null), 'Der Shop geht nach 24 Stunden offline und der Preis steigt.');
  assert.equal(verbatimMessage('Sag Claude wörtlich: mach die Tests grün', null), 'Mach die Tests grün');
  assert.equal(dictatedMessage('Kannst du Pinterest Scraper bitte ausrichten: der Preis passt so.'), 'Der Preis passt so.');
  assert.equal(dictatedMessage('Okay: das klingt gut'), null, 'Doppelpunkt ohne Senden-Wort ist kein Diktat');
});

// Reinreden (06.12.): "mhm" lässt sie weiterreden, "warte" stoppt, Inhalt unterbricht.
test('overlapKind: Bestätigung, Lachen, Stopp, echtes Reinreden, unklar', () => {
  for (const t of ['mhm', 'ja ja', 'Genau.', 'okay, stimmt', 'ah krass']) assert.equal(overlapKind(t), 'ack', t);
  for (const t of ['haha', 'Hihi.']) assert.equal(overlapKind(t), 'laugh', t);
  for (const t of ['warte mal', 'Stopp!', 'Moment', 'nein nein']) assert.equal(overlapKind(t), 'stop', t);
  for (const t of ['Ja, genau, aber mach das anders', 'Was meinst du damit?']) assert.equal(overlapKind(t), 'talk', t);
  for (const t of ['Pinterest', '']) assert.equal(overlapKind(t), 'unsure', t);
});

// 06.12.: "Haha…" read out is no laugh. A direction names a real sound from her clip library.
test('soundKind: Regieanweisung → Clip-Art', () => {
  assert.equal(soundKind('lacht'), 'laugh');
  assert.equal(soundKind('lacht leise'), 'giggle');
  assert.equal(soundKind('kichert'), 'giggle');
  assert.equal(soundKind('stöhnt'), 'moan');
  assert.equal(soundKind('stöhnt leise'), 'moan_soft');
  assert.equal(soundKind('stöhnt heftig'), 'moan_intense');
  assert.equal(soundKind('stöhnt laut auf'), 'moan_intense');
  assert.equal(soundKind('seufzt'), 'sigh');
  assert.equal(soundKind('keucht'), 'pant');
  assert.equal(soundKind('schnappt nach Luft'), 'gasp');
  assert.equal(soundKind('summt'), 'hum');
  assert.equal(soundKind('lächelt'), null);
});

test('splitActions: ein Laut trägt seine Clip-Art', () => {
  const parts = splitActions('Echt jetzt? *lacht* Du bist verrückt.');
  assert.deepEqual(parts.map((p) => p.kind ?? null), [null, 'laugh', null]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemSession, FILLERS, type RemOut, type RemDeps } from './session';
import { TerminalBoard } from './terminals';
import { RemMemory } from './memory';
import { LlmOffline, type ChatMsg, type LlmEvent } from './llm';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';

type Round = LlmEvent[] | Error;

function setup(rounds: Round[], over: Partial<Omit<RemDeps, 'toolBase'>> & { toolBase?: Partial<RemDeps['toolBase']> } = {}) {
  const { toolBase: tb, ...rest } = over;
  const out: RemOut[] = [];
  const seen: ChatMsg[][] = [];
  const board = new TerminalBoard({ sessions: () => [{ id: 'p1' }], title: () => 'Pinterest Scraper', device: 'Mac' });
  let session: RemSession | null = null;
  const deps: RemDeps = {
    // Like the phone: a piece that arrives is played, which lets the voice run ahead.
    send: (m) => { out.push(m); if (m.type === 'rem:speech') setImmediate(() => session?.played((m.payload as { seq: number }).seq)); },
    model: async () => 'qwen/qwen4-35b-a3b',
    llm: async function* (req) {
      seen.push(req.messages.map((m) => ({ ...m })));
      const r = rounds.shift() ?? [];
      if (r instanceof Error) throw r;
      for (const ev of r) { await new Promise((res) => setImmediate(res)); if (req.signal.aborted) return; yield ev; }
    },
    synth: async (text) => { await new Promise((res) => setImmediate(res)); return { audio: Buffer.from(text), ms: 500, envelope: [0.5] }; },
    voice: { ref: '/r.wav', refText: 'Привет' },
    board,
    memory: new RemMemory(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rem-s-')), 'h.json')),
    ...rest,
    toolBase: { board, readRecap: async () => 'x', screen: async () => null, press: () => true, paste: async () => true, peerAction: () => {}, ...tb },
  };
  const s = new RemSession(deps);
  session = s;
  return { s, out, seen, board };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
/** Waits until the turn is over (end piece or a subtitle-only answer) — robust when the suite runs in parallel. */
async function done(out: RemOut[], ms = 4000): Promise<void> {
  const until = Date.now() + ms;
  const over = () => out.some((m) => (m.type === 'rem:speech' && (m.payload as { last: boolean }).last) || m.type === 'rem:text');
  while (!over() && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
}
const speech = (out: RemOut[]) => out.filter((m) => m.type === 'rem:speech').map((m) => m.payload as { seq: number; text: string; last: boolean; lang: string });

test('zwei Sätze → zwei Stücke der Reihe nach, dann ein Schluss-Stück', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Привет! Da bist ' }, { type: 'text', delta: 'du ja.' }]]);
  s.open(); s.hear('hallo'); await done(out);
  assert.deepEqual(speech(out).map((p) => [p.seq, p.text, p.last, p.lang]), [[0, 'Привет!', false, 'russian'], [1, 'Da bist du ja.', false, 'german'], [2, '', true, 'german']]);
});

test('Links werden nicht gesprochen, sondern als Quellen geschickt', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Hier ist was: https://qwen.ai/live. Schau mal.' }]]);
  s.open(); s.hear('such mal'); await done(out);
  assert.ok(speech(out).every((p) => !p.text.includes('http')));
  assert.deepEqual(out.find((m) => m.type === 'rem:sources')?.payload, { urls: ['https://qwen.ai/live'] });
});

test('stop() mitten im Strom → danach kein Stück mehr', async () => {
  const many: LlmEvent[] = Array.from({ length: 20 }, (_, i) => ({ type: 'text', delta: `Satz ${i}. ` }));
  const { s, out } = setup([many]);
  s.open(); s.hear('erzähl'); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  s.stop(); const n = speech(out).length; await settle();
  assert.equal(speech(out).length, n);
  assert.ok(n < 20);
});

test('LM Studio aus → Rem schläft und sagt es im Untertitel', async () => {
  const { s, out } = setup([new LlmOffline('down')]);
  s.open(); s.hear('hallo'); await done(out);
  assert.ok(out.some((m) => m.type === 'rem:state' && (m.payload as { state: string }).state === 'sleep'));
  assert.match(String((out.find((m) => m.type === 'rem:text')?.payload as { text: string })?.text), /LM Studio/);
});

test('Werkzeug-Aufruf → Ergebnis geht in die zweite Runde', async () => {
  const { s, seen, out } = setup([[{ type: 'tools', calls: [{ id: 'c1', name: 'terminals', args: '{}' }] }], [{ type: 'text', delta: 'Alles ruhig.' }]]);
  s.open(); s.hear('was läuft?'); await done(out);
  const second = seen[1];
  assert.equal(second[second.length - 1].role, 'tool');
  assert.match(second[second.length - 1].content, /Pinterest Scraper/);
});

test('Ereignis während eines Zugs wird danach gesprochen', async () => {
  const { s, out, board } = setup([[{ type: 'text', delta: 'Erster Satz. ' }, { type: 'text', delta: 'Zweiter Satz.' }]]);
  s.open(); s.hear('hallo');
  board.noteActivity('p1', { task: 'Parser', state: 'working' });
  board.noteActivity('p1', { task: 'Parser', state: 'done' });
  const until = Date.now() + 4000;
  while (speech(out).filter((p) => p.last).length < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
  const texts = speech(out).map((p) => p.text).filter(Boolean);
  assert.deepEqual(texts.slice(0, 2), ['Erster Satz.', 'Zweiter Satz.']);
  assert.match(texts[2], /Pinterest Scraper ist fertig/);
  assert.ok(out.some((m) => m.type === 'rem:card'));
});

test('Raum zu → keine Ereignisse', async () => {
  const { out, board } = setup([]);
  board.noteActivity('p1', { task: 'Parser', state: 'done' });
  await settle();
  assert.equal(out.length, 0);
});

test('gemischter Satz: das russische Wort kommt als eigenes, russisch gesprochenes Stück', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Спасибо — das heißt danke.' }]]);
  s.open(); s.hear('wie sagt man danke'); await done(out);
  assert.deepEqual(speech(out).filter((p) => p.text).map((p) => [p.text, p.lang]), [['Спасибо —', 'russian'], ['das heißt danke.', 'german']]);
});

test('schon geantwortet + nur Anzeige-Werkzeug (show) → keine zweite Runde, die alles wiederholt', async () => {
  const { s, out, seen } = setup([
    [{ type: 'text', delta: 'Alles ruhig.' }, { type: 'tools', calls: [{ id: 'c1', name: 'show', args: '{"kind":"overview"}' }] }],
    [{ type: 'text', delta: 'Nochmal: alles ruhig.' }],
  ]);
  s.open(); s.hear('was läuft?'); await done(out);
  assert.deepEqual(speech(out).filter((p) => p.text).map((p) => p.text), ['Alles ruhig.']);
  assert.equal(seen.length, 1);
  assert.ok(out.some((m) => m.type === 'rem:panel'), 'die Übersicht geht trotzdem auf');
});

test('die Stimme bekommt Zahlwörter, der Untertitel behält die Ziffern', async () => {
  const said: string[] = [];
  const { s, out } = setup([[{ type: 'text', delta: '27 Tests grün.' }]], {
    synth: async (text) => { said.push(text); return { audio: Buffer.from(text), ms: 500, envelope: [0.5] }; },
  });
  s.open(); s.hear('und?'); await done(out);
  assert.deepEqual(said.filter((x) => !(FILLERS.ask as readonly string[]).concat(FILLERS.tell).includes(x)), ['siebenundzwanzig Tests grün.']);
  assert.equal(speech(out)[0].text, '27 Tests grün.');
});

test('ein Stück nur aus Satzzeichen (Rest um einen Link) wird nicht gesprochen', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Hier ist was: https://qwen.ai/live. Schau mal.' }]]);
  s.open(); s.hear('such mal'); await done(out);
  assert.deepEqual(speech(out).filter((p) => p.text).map((p) => p.text), ['Hier ist was', 'Schau mal.']);
});

test('open() bei schon offenem Raum (Blase → zurück) stört den laufenden Zug nicht', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Gleich.' }]]);
  s.open(); s.hear('und?');
  const before = out.length;
  s.open();
  const states = out.slice(before).filter((m) => m.type === 'rem:state').map((m) => (m.payload as { state: string }).state);
  assert.deepEqual(states, [], 'kein „hört zu“ mitten im Denken');
  assert.ok(out.slice(before).some((m) => m.type === 'rem:terminals'), 'die Liste kommt trotzdem frisch');
  await done(out);
});

test('Fehler im Gespräch landet im Server-Protokoll (nicht still verschluckt)', async () => {
  const lines: string[] = [];
  const { s, out } = setup([new Error('kaputtes JSON vom Modell')], { log: (l) => lines.push(l) });
  s.hear('Hallo');
  await done(out);
  assert.ok(lines.some((l) => l.includes('kaputtes JSON vom Modell')), lines.join('\n'));
  assert.ok(lines.some((l) => /turn \d+ start/.test(l)), 'Beginn jeder Runde wird protokolliert');
});

test('*pause* wird nicht vorgelesen: Untertitel ohne Sternchen, die Stimme bekommt Stille davor', async () => {
  const calls: Array<{ text: string; leadMs?: number }> = [];
  const { s, out } = setup([[{ type: 'text', delta: '*pause* Na. *pause* Bei den Terminals ist alles entspannt.' }]], {
    synth: async (text, opts) => { calls.push({ text, leadMs: (opts as { leadMs?: number }).leadMs }); return { audio: Buffer.from(text), ms: 500, envelope: [0.5] }; },
  });
  s.hear('Was läuft?');
  await done(out);
  const texts = out.filter((m) => m.type === 'rem:speech').map((m) => (m.payload as { text: string }).text).filter(Boolean);
  assert.ok(texts.every((t) => !t.includes('*') && !/pause/i.test(t)), texts.join(' | '));
  assert.equal(calls[0].leadMs ?? 0, 0, 'am Anfang der Antwort keine Pause (sie hat eben erst nachgedacht)');
  assert.equal(calls[1].leadMs, 600, JSON.stringify(calls));
});

// Fold 05.12.: auf ein verhörtes „Yeah, Schraube auf die Züge.“ kam gar nichts (0 Stücke) — der Nutzer wartete.
test('Rem schweigt nie: ohne Antwort des Modells fragt sie nach', async () => {
  const { s, out } = setup([[]]);
  s.hear('Yeah, Schraube auf die Züge.');
  await done(out);
  const said = out.filter((m) => m.type === 'rem:speech').map((m) => (m.payload as { text: string }).text).join(' ');
  assert.match(said, /nicht (ganz )?verstanden|nochmal/i);
});

test('Nachschauen dauert: sofort ein kurzer Satz, bevor die Antwort kommt', async () => {
  const lines: string[] = [];
  const { s, out } = setup([
    [{ type: 'tools', calls: [{ id: 'c1', name: 'recap', args: '{"terminal":"Pinterest Scraper"}' }] }],
    [{ type: 'text', delta: 'Der Scraper hat den Parser repariert.' }],
  ], { log: (l) => lines.push(l) });
  s.hear('Was macht der Pinterest Scraper?');
  await done(out);
  const said = out.filter((m) => m.type === 'rem:speech').map((m) => (m.payload as { text: string }).text).filter(Boolean);
  assert.match(said[0], /Moment|schau/i, said.join(' | '));
  assert.match(said[said.length - 1], /Parser repariert/);
  assert.ok(lines.some((l) => l.includes('recap(Pinterest Scraper)')), lines.join('\n'));
});

// ── Feld-Test 05.12.: Meldungen nur „X ist fertig.“, und „Terminal ist weg“ ohne nachzusehen ──

const screenOf = (rows: string[]) => async () => ({ rows, cursorX: 0, cursorY: rows.length - 1, cols: 80 });

test('Meldung: Rem fasst von sich aus zusammen, was fertig ist und was er tun muss (Bildschirm im Zug)', async () => {
  const { s, out, seen, board } = setup([[{ type: 'text', delta: 'Der Parser ist durch, alle Tests grün. Er fragt, ob er pushen soll.' }]],
    { toolBase: { screen: screenOf(['42 Tests grün', 'Soll ich pushen?']) } });
  s.open();
  board.noteActivity('p1', { task: 'Parser', state: 'working' });
  board.noteActivity('p1', { task: 'Parser', state: 'done' });
  await done(out);
  const note = String(seen[0]?.at(-1)?.content ?? '');
  assert.match(note, /Pinterest Scraper/);
  assert.match(note, /Soll ich pushen\?/, 'Bildschirm-Ende steckt in der Meldung');
  const texts = speech(out).map((p) => p.text).filter(Boolean);
  assert.equal(texts.join(' '), 'Der Parser ist durch, alle Tests grün. Er fragt, ob er pushen soll.');
  assert.ok(out.some((m) => m.type === 'rem:card'), 'Karte kommt sofort');
});

test('Meldung ohne LM Studio → wenigstens der feste Satz', async () => {
  const { s, out, board } = setup([], { model: async () => null });
  s.open();
  board.noteActivity('p1', { task: 'Parser', state: 'working' });
  board.noteActivity('p1', { task: 'Parser', state: 'done' });
  await done(out);
  assert.deepEqual(speech(out).map((p) => p.text).filter(Boolean), ['Pinterest Scraper ist fertig.']);
});

test('„Das Terminal ist nicht mehr da“ ohne Werkzeug wird nicht gesprochen — Rem muss es richtig machen', async () => {
  const { s, out, seen } = setup([
    [{ type: 'text', delta: 'Na, das Terminal scheint gerade nicht mehr da zu sein. Soll ich die Übersicht ziehen?' }],
    [{ type: 'text', delta: 'Gut, ich sag es ihm.' }],
  ]);
  s.open(); s.hear('Ja, bitte.');
  await done(out);
  const texts = speech(out).map((p) => p.text).filter(Boolean);
  assert.ok(!texts.some((t) => /nicht mehr da/.test(t)), `nicht gesprochen: ${JSON.stringify(texts)}`);
  assert.deepEqual(texts, ['Gut, ich sag es ihm.']);
  const hint = String(seen[1]?.at(-1)?.content ?? '');
  assert.match(hint, /Pinterest Scraper/, 'Hinweis nennt die offenen Terminals');
});

test('alte „Terminal ist weg“-Sätze aus dem Gedächtnis gehen nicht ans Modell', async () => {
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Okay.' }]]);
  const mem = (s as unknown as { deps: RemDeps }).deps.memory;
  mem.add({ role: 'assistant', content: 'Kein Stress, das Terminal scheint sich schon selbst beendet zu haben.' });
  mem.add({ role: 'assistant', content: 'Improve LP baut gerade.' });
  s.open(); s.hear('Und jetzt?');
  await done(out);
  const sent = seen[0].map((m) => String(m.content)).join('\n');
  assert.ok(!/selbst beendet/.test(sent));
  assert.match(sent, /Improve LP baut gerade/);
});

test('„Ich hab’s ihm gesagt“ ohne Werkzeug wird nicht gesprochen — Rem muss es wirklich tun', async () => {
  const { s, out, seen } = setup([
    [{ type: 'text', delta: "Ich hab's ihm gesagt, er legt los." }],
    [{ type: 'text', delta: 'Moment, das mach ich richtig.' }],
  ]);
  s.open(); s.hear('Kannst du dem Scraper ausrichten, er soll weitermachen?');
  await done(out);
  const texts = speech(out).map((p) => p.text).filter(Boolean);
  assert.ok(!texts.some((t) => /gesagt/.test(t)), JSON.stringify(texts));
  assert.match(String(seen[1]?.at(-1)?.content ?? ''), /send_words/);
});

const waitFor = async (f: () => unknown, ms = 3000) => { const until = Date.now() + ms; while (!f() && Date.now() < until) await new Promise((r) => setTimeout(r, 10)); return f(); };

// 06.12.: his "ja" (or a piece of his sentence) went out instead of what she had offered.
test('„Ja, bitte.“ auf Rems Angebot → sie schickt die angebotene Anweisung in ihren Worten (tell), nicht sein Ja', async () => {
  const pasted: string[] = [];
  const { s, out, seen } = setup([
    [{ type: 'tools', calls: [{ id: 'c1', name: 'screen', args: '{"terminal":"Pinterest Scraper"}' }] }],
    [{ type: 'text', delta: 'Er fragt, ob der Plan passt. Willst du, dass ich ihm sage, er soll loslegen?' }],
    [{ type: 'tools', calls: [{ id: 'c2', name: 'tell', args: '{"terminal":"Pinterest Scraper","message":"Der Plan passt, leg bitte los."}' }] }],
    [{ type: 'text', delta: 'Ist raus.' }],
  ], { toolBase: { paste: async (sid, t) => { pasted.push(`${sid} ${t}`); return true; } } });
  s.open(); s.hear('Was ist bei dem Scraper los?');
  await done(out);
  out.length = 0;
  s.hear('Ja, bitte.');
  const conf = await waitFor(() => out.find((m) => m.type === 'rem:confirm')) as { payload: { id: string; text: string; own?: boolean; secs?: number } } | undefined;
  assert.ok(conf, 'Countdown erscheint');
  assert.equal(conf.payload.text, 'Der Plan passt, leg bitte los.');
  assert.equal(conf.payload.own, true);
  assert.ok((conf.payload.secs ?? 0) >= 5, 'Zeit zum Lesen');
  s.confirm(conf.payload.id, true);
  await done(out);
  assert.deepEqual(pasted, ['p1 Der Plan passt, leg bitte los.\r']);
  assert.match(JSON.stringify(seen[2]), /Ja gesagt zu deinem Angebot/);
});

test('ein Ja mit eigenem Inhalt nach dem Angebot geht ans Modell (das schickt dann seine Worte)', async () => {
  const { s, out, seen } = setup([
    [{ type: 'text', delta: 'Pinterest Scraper fragt nach dem Plan. Soll ich ihm sagen, er soll loslegen?' }],
    [{ type: 'text', delta: 'Okay.' }],
  ]);
  s.open(); s.hear('Was ist beim Scraper?');
  await done(out);
  out.length = 0;
  s.hear('Ja, aber sag ihm, er soll erst mit Phase eins anfangen.');
  await done(out);
  assert.equal(seen.length, 2);
});

test('Unterbrechung merkt nur Gesagtes', async () => {
  const out: RemOut[] = [];
  // A phone that plays only what the test says.
  const { s } = setup([[{ type: 'text', delta: 'Erster Satz. Zweiter Satz. Dritter Satz.' }]], { send: (m) => out.push(m) });
  s.open(); s.hear('erzähl');
  s.played(0); s.played(1); s.played(2);   // let the voice run ahead
  await done(out);
  const mem = () => (s as unknown as { deps: { memory: RemMemory } }).deps.memory.load().filter((m) => m.role === 'assistant').map((m) => m.content);
  assert.deepEqual(mem(), ['Erster Satz. Zweiter Satz. Dritter Satz.']);
  // He talks over her while the phone plays the first sentence.
  const freshOut: RemOut[] = [];
  out.length = 0;
  (s as unknown as { played_: number }).played_ = 0;
  s.interrupt();
  freshOut.push(...out);
  assert.deepEqual(mem(), ['Erster Satz. …']);
  assert.ok(freshOut.some((m) => m.type === 'rem:interrupt'));
  assert.ok(freshOut.some((m) => m.type === 'rem:state' && (m.payload as { state: string }).state === 'listen'));
});

test('Unterbrechung mitten im Strom: kein weiteres Stück, Gesagtes gemerkt', async () => {
  const nouns = ['Apfel', 'Birne', 'Kirsche', 'Dattel', 'Erdbeere', 'Feige', 'Guave', 'Himbeere', 'Ingwer', 'Johannisbeere', 'Kiwi', 'Limette', 'Mango', 'Nektarine', 'Orange', 'Papaya', 'Quitte', 'Rhabarber', 'Stachelbeere', 'Traube'];
  const many: LlmEvent[] = nouns.map((n) => ({ type: 'text', delta: `Das ist die ${n}. ` }));
  const out: RemOut[] = [];
  const { s } = setup([many], { send: (m) => out.push(m) });   // the phone plays only piece 0
  s.open(); s.hear('erzähl');
  while (speech(out).length < 2) await new Promise((r) => setTimeout(r, 5));
  s.played(0);
  s.interrupt();
  const n = speech(out).length;
  await settle();
  assert.equal(speech(out).length, n, 'nichts mehr nach der Unterbrechung');
  const mem = (s as unknown as { deps: { memory: RemMemory } }).deps.memory.load().filter((m) => m.role === 'assistant').map((m) => m.content);
  assert.equal(mem.length, 1);
  assert.equal(mem[0], 'Das ist die Apfel. …');
  assert.ok(!/Traube/.test(mem[0]), mem[0]);
});

// Field 05.12.: "Sag, dass diese 7 Dollar klar gehen." — the model invented the start word, nothing went out.
test('Weiterleiten ohne Modell: „Sag Pinterest Scraper, …“ geht nach dem Countdown raus, „Sag ihm noch …“ an dasselbe Terminal', async () => {
  const pasted: string[] = [];
  const { s, out, seen } = setup([], { toolBase: { paste: async (sid, t) => { pasted.push(`${sid} ${t}`); return true; } } });
  s.open();
  s.hear('Sag Pinterest Scraper, die 7 Dollar gehen klar.', { voice: true });
  let conf = await waitFor(() => out.find((m) => m.type === 'rem:confirm')) as { payload: { id: string; text: string } } | undefined;
  assert.equal(conf?.payload.text, 'Die 7 Dollar gehen klar.');
  s.confirm(conf!.payload.id, true);
  await done(out);
  assert.match(speech(out).map((p) => p.text).join(' '), /Pinterest Scraper hat deine Nachricht/);
  assert.equal(seen.length, 0, 'kein Modell-Zug');
});

// "Sag ihm, dass …" is reported speech: she words it (06.12.), sent to the terminal at hand.
test('„Sag ihm noch, dass …“ → Rem formuliert es selbst (tell) für dasselbe Terminal', async () => {
  const pasted: string[] = [];
  const { s, out, seen } = setup([
    [{ type: 'tools', calls: [{ id: 'c1', name: 'tell', args: '{"message":"Lass danach bitte die Tests laufen."}' }] }],
    [{ type: 'text', delta: 'Mach ich.' }],
  ], { toolBase: { paste: async (sid, t) => { pasted.push(`${sid} ${t}`); return true; } } });
  s.open();
  s.hear('Sag Pinterest Scraper, die 7 Dollar gehen klar.', { voice: true });
  let conf = await waitFor(() => out.find((m) => m.type === 'rem:confirm')) as { payload: { id: string; text: string } } | undefined;
  s.confirm(conf!.payload.id, true);
  await done(out);
  out.length = 0;
  s.hear('Und sag ihm noch, dass er danach die Tests laufen lassen soll.', { voice: true });
  conf = await waitFor(() => out.find((m) => m.type === 'rem:confirm')) as typeof conf;
  assert.equal(conf?.payload.text, 'Lass danach bitte die Tests laufen.');
  s.confirm(conf!.payload.id, true);
  await done(out);
  assert.deepEqual(pasted, ['p1 Die 7 Dollar gehen klar.\r', 'p1 Lass danach bitte die Tests laufen.\r']);
  assert.equal(seen.length, 2, 'ein Modell-Zug (Werkzeug + Antwort), nur für den zweiten Satz');
});

test('send_words mit erfundenem Startwort: die Nachricht kommt aus seinem Satz', async () => {
  const pasted: string[] = [];
  const { s, out } = setup([
    [{ type: 'tools', calls: [{ id: 'c1', name: 'send_words', args: '{"terminal":"Pinterest Scraper","from_word":"Ich hab gesagt GoFoot."}' }] }],
    [{ type: 'text', delta: 'Erledigt.' }],
  ], { toolBase: { paste: async (sid, t) => { pasted.push(`${sid} ${t}`); return true; } } });
  s.open();
  s.hear('Kannst du Pinterest Scraper bitte ausrichten: der Preis passt so.');
  const conf = await waitFor(() => out.find((m) => m.type === 'rem:confirm')) as { payload: { id: string; text: string } } | undefined;
  assert.ok(conf, 'Countdown statt Rückfrage');
  s.confirm(conf.payload.id, true);
  await done(out);
  assert.equal(pasted.length, 1);
  assert.match(pasted[0], /^p1 /);
});

test('[still]: ein Satz, der nicht ihr galt — keine Antwort, nichts im Gedächtnis', async () => {
  const { s, out } = setup([[{ type: 'text', delta: '[still]' }]]);
  const mem = (s as unknown as { deps: RemDeps }).deps.memory;
  s.open();
  s.hear('Ja Mama, ich komm gleich runter zum Essen.', { voice: true });
  await waitFor(() => out.some((m) => m.type === 'rem:speech' && (m.payload as { last: boolean }).last), 2000);
  assert.deepEqual(speech(out).map((p) => p.text).filter(Boolean), [], 'nichts gesagt');
  assert.deepEqual(mem.load(), []);
});

test('ihre eigenen Worte kommen übers Mikro zurück → verworfen, kein Modell-Zug', async () => {
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Mischa ist auch noch wach? Der Junge von dir, der 17-jährige – oder meinst du eine andere Mai?' }]]);
  s.open(); s.hear('Ist Mai noch wach?'); await done(out);
  s.hear('Der Junge von dir, der ist im Zeitjährige. Oder meinst du eine andere Mai?', { voice: true });
  await settle();
  assert.equal(seen.length, 1, 'kein zweiter Zug');
  // typed, the same words are his
});

test('gesprochener Satz an jemand anderen (Prüfung sagt „ja“): keine Antwort, kein Gedächtnis; getippt wird nie geprüft', async () => {
  const asked: string[] = [];
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Klar, ich bin da.' }]], { elsewhere: async (_m, _c, heard) => { asked.push(heard); return /Mama/.test(heard); } });
  const mem = (s as unknown as { deps: RemDeps }).deps.memory;
  s.open();
  s.hear('Ja Mama, ich komm gleich runter zum Essen.', { voice: true });
  await waitFor(() => out.some((m) => m.type === 'rem:speech' && (m.payload as { last: boolean }).last), 2000);
  assert.equal(seen.length, 0, 'kein Modell-Zug');
  assert.deepEqual(mem.load(), []);
  out.length = 0;
  s.hear('Bist du noch da?');
  await done(out);
  assert.deepEqual(asked, ['Ja Mama, ich komm gleich runter zum Essen.'], 'getippt: keine Prüfung');
  assert.match(speech(out).map((p) => p.text).join(' '), /ich bin da/);
});

// 05.12.: time + terminals inside the system text made LM Studio re-read ~4,300 tokens (2.4 s) on 89 turns.
test('System-Text bleibt von Zug zu Zug gleich; Uhrzeit, Terminals und Stand stehen vor seinem Satz; gespeichert wird nur sein Satz', async () => {
  let t = new Date('2026-12-06T10:00:00Z');
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Eins.' }], [{ type: 'text', delta: 'Zwei.' }]], {
    now: () => t,
    brief: (id) => (id === 'p1' ? 'Parser umgebaut, Tests grün.' : null),
  });
  const mem = (s as unknown as { deps: RemDeps }).deps.memory;
  s.open(); s.hear('Was läuft?'); await done(out);
  t = new Date('2026-12-06T10:07:00Z'); out.length = 0;
  s.hear('Und jetzt?'); await done(out);
  assert.equal(seen[0][0].content, seen[1][0].content, 'System-Text unverändert');
  const last = String(seen[1].at(-1)?.content);
  assert.match(last, /Lage jetzt/);
  assert.match(last, /Pinterest Scraper .*\n\s+Stand: Parser umgebaut, Tests grün\./);
  assert.match(last, /Und jetzt\?$/);
  assert.deepEqual(mem.load().filter((m) => m.role === 'user').map((m) => m.content), ['Was läuft?', 'Und jetzt?']);
});

// 05.12.: "ich zeig's dir" — and nothing opened. Showing is done by the server, not the model.
const scr = { screen: async () => ({ rows: ['$ npm test', '✓ 42 Tests grün'] }) } as unknown as Partial<RemDeps['toolBase']>;
const panels = (out: RemOut[]) => out.filter((m) => m.type === 'rem:panel').map((m) => m.payload as { kind: string; name?: string });

test('„Zeig mir den Pinterest Scraper“: Paneel geht vor dem Modell auf; das Modell weiß es und sieht den Bildschirm', async () => {
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Alle Tests grün.' }]], { toolBase: scr });
  s.open(); s.hear('Zeig mir den Pinterest Scraper.'); await done(out);
  assert.deepEqual(panels(out).map((p) => [p.kind, p.name]), [['terminal', 'Pinterest Scraper']]);
  const last = String(seen[0].at(-1)?.content);
  assert.match(last, /schon erledigt.*Pinterest Scraper.*offen/s);
  assert.match(last, /42 Tests grün/);
});

test('„Ja“ auf ihr „Soll ich dir zeigen …?“ öffnet das Terminal — nichts wird ans Terminal gesendet', async () => {
  let pasted = 0;
  const { s, out } = setup([[{ type: 'text', delta: 'Der Scraper ist fertig. Soll ich dir zeigen, was er gerade macht?' }], [{ type: 'text', delta: 'Da, alles grün.' }]], { toolBase: { ...scr, paste: async () => { pasted++; return true; } } });
  s.open(); s.hear('Was macht der Scraper?'); await done(out);
  out.length = 0;
  s.hear('Ja.'); await done(out);
  assert.deepEqual(panels(out).map((p) => p.name), ['Pinterest Scraper']);
  assert.equal(pasted, 0);
  assert.ok(!out.some((m) => m.type === 'rem:confirm'));
});

test('Sie sagt „ich zeig’s dir“ ohne Werkzeug → der Server öffnet das Terminal, um das es ging', async () => {
  const { s, out } = setup([[{ type: 'text', delta: "Moment, ich zeig's dir." }]], { toolBase: scr });
  s.open(); s.hear('Was ist beim Scraper los?'); await done(out);
  await settle();
  assert.deepEqual(panels(out).map((p) => p.name), ['Pinterest Scraper']);
});

test('„Mach das wieder zu“ schließt ohne Modell', async () => {
  const { s, out, seen } = setup([], { toolBase: scr });
  s.open(); s.hear('Mach das wieder zu.'); await done(out);
  assert.deepEqual(panels(out).map((p) => p.kind), ['close']);
  assert.equal(seen.length, 0);
});

// "Nicht flüssig": he paused, she started thinking, the mic went off and his second half was lost (337× on 05.12.).
test('Er redet weiter, während sie noch denkt → ein Satz, eine Antwort, im Gedächtnis nur der ganze Satz', async () => {
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Alles klar, beides.' }]]);
  const mem = (s as unknown as { deps: RemDeps }).deps.memory;
  s.open();
  s.hear('Schau mal beim Scraper', { voice: true });
  s.hear('und dann sag mir, ob die Tests laufen.', { voice: true });
  await done(out);
  assert.equal(String(seen.at(-1)?.at(-1)?.content).split('\n\n').at(-1), 'Schau mal beim Scraper und dann sag mir, ob die Tests laufen.');
  assert.deepEqual(mem.load().filter((m) => m.role === 'user').map((m) => m.content), ['Schau mal beim Scraper und dann sag mir, ob die Tests laufen.']);
  assert.deepEqual(speech(out).filter((p) => p.text).map((p) => p.text), ['Alles klar, beides.']);
  assert.equal(seen.length, 1, 'die erste Hälfte allein ging nie ans Modell');
});

test('Denk-Laut: kommt nach 0,8 s ohne Antwort ein „Hmm, Moment.“ aus dem Vorrat; ihre Antwort verliert dann das eigene „Hm,“', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { s, out } = setup([], {
    llm: async function* () { await gate; yield { type: 'text', delta: 'Hm, der Parser läuft.' } as LlmEvent; },
  });
  s.open();
  await new Promise((r) => setTimeout(r, 50));   // fillers are voiced at open
  s.hear('Was macht der Scraper?', { voice: true });
  await new Promise((r) => setTimeout(r, 1000));
  release();
  await done(out);
  assert.deepEqual(speech(out).filter((p) => p.text).map((p) => p.text), ['Hmm, Moment.', 'Der Parser läuft.']);
});

test('Schnelle Antwort → kein Denk-Laut; getippt → nie', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Läuft.' }], [{ type: 'text', delta: 'Ja.' }]]);
  s.open(); await new Promise((r) => setTimeout(r, 50));
  s.hear('Läuft der Scraper?', { voice: true }); await done(out);
  await new Promise((r) => setTimeout(r, 900));
  out.length = 0;
  s.hear('Und jetzt?'); await done(out);
  assert.deepEqual(speech(out).filter((p) => p.text).map((p) => p.text), ['Ja.']);
});

// 06.12.: two of his sentences to her were judged "not for her" and lost; the next one was answered alone.
test('Als „nicht an sie“ eingestuft: geht nicht verloren — sein nächster Satz nimmt ihn mit', async () => {
  let calls = 0;
  const { s, out, seen } = setup([[{ type: 'text', delta: 'Mhm, beides gehört.' }]], {
    elsewhere: async () => ++calls === 1,
  });
  s.open();
  s.hear('Weißt du, was ich heute gemacht habe? Ich war am Meer.', { voice: true }); await done(out);
  out.length = 0;
  s.hear('Hast du mir überhaupt zugehört?', { voice: true }); await done(out);
  assert.match(String(seen.at(-1)?.at(-1)?.content), /Ich war am Meer\. Hast du mir überhaupt zugehört\?$/);
});

// 06.12.: talked over, she just went silent. Now a clip in her voice answers at once.
function clipLib() {
  const clips = [
    { id: 'so', kind: 'sorry', text: 'Oh – sorry, sag du.', ms: 900, file: 'so.wav' },
    { id: 'go', kind: 'go_on', text: 'Ja? Sag.', ms: 500, file: 'go.wav' },
    { id: 'wh', kind: 'what', text: 'Mhm?', ms: 400, file: 'wh.wav' },
    { id: 'la', kind: 'laugh', text: 'Hihi.', ms: 600, file: 'la.wav' },
  ] as const;
  return { all: () => clips.slice(), pick: (k: string) => clips.find((c) => c.kind === k) ?? null, audio: (id: string) => Buffer.from(`wav-${id}`), has: (k: string) => clips.some((c) => c.kind === k) };
}
const clipsOut = (out: RemOut[]) => out.filter((m) => m.type === 'rem:clip').map((m) => (m.payload as { id: string }).id);

test('sendClips: alle Clips mit Ton ans Telefon', () => {
  const { s, out } = setup([], { clips: clipLib() as never });
  s.sendClips();
  const m = out.find((x) => x.type === 'rem:clips');
  const list = (m?.payload as { clips: Array<{ id: string; audio: string }> }).clips;
  assert.equal(list.length, 4);
  assert.equal(Buffer.from(list[0].audio, 'base64').toString(), 'wav-so');
});

test('interrupt(talk): erst rem:interrupt, dann „Oh – sorry, sag du.“; binnen 3 min danach nur „Ja? Sag.“', async () => {
  const long: LlmEvent[] = Array.from({ length: 30 }, (_, i) => ({ type: 'text', delta: `Satz ${i} geht weiter. ` }));
  const { s, out } = setup([long, long], { clips: clipLib() as never });
  s.open(); s.hear('erzähl');
  await waitFor(() => out.find((m) => m.type === 'rem:speech'));
  s.interrupt('talk');
  const iInt = out.findIndex((m) => m.type === 'rem:interrupt'), iClip = out.findIndex((m) => m.type === 'rem:clip');
  assert.ok(iInt >= 0 && iClip > iInt, 'Clip nach dem Stopp');
  s.hear('erzähl weiter');
  await waitFor(() => out.filter((m) => m.type === 'rem:speech').length > 1 && out.findIndex((m, i) => i > iClip && m.type === 'rem:speech') > 0);
  s.interrupt('talk');
  assert.deepEqual(clipsOut(out), ['so', 'go']);
});

test('interrupt(stop) → „Mhm?“', async () => {
  const long: LlmEvent[] = Array.from({ length: 30 }, (_, i) => ({ type: 'text', delta: `Satz ${i} geht weiter. ` }));
  const { s, out } = setup([long], { clips: clipLib() as never });
  s.open(); s.hear('erzähl');
  await waitFor(() => out.find((m) => m.type === 'rem:speech'));
  s.interrupt('stop');
  assert.deepEqual(clipsOut(out), ['wh']);
});

test('react: Lachen nur bei offenem Raum, nach dem laufenden Stück (after)', () => {
  const { s, out } = setup([], { clips: clipLib() as never });
  assert.equal(s.react('laugh'), false);
  assert.deepEqual(clipsOut(out), []);
  s.open();
  assert.equal(s.react('laugh'), true);
  const m = out.find((x) => x.type === 'rem:clip');
  assert.deepEqual(m?.payload, { id: 'la', text: 'Hihi.', ms: 600, after: true });
});

// Her "mhm" in his pauses: the model picks the kind, the session keeps it rare and out of work.
test('backchannel: spielt die gewählte Art, höchstens alle 5 s, nie bei Arbeitsbefehlen, nie wenn er weiterspricht', async () => {
  const kinds: string[] = [];
  const lib = { ...clipLib(), pick: (k: string) => { kinds.push(k); return { id: `bc-${k}`, kind: k, text: k, ms: 400, file: 'x' } as never; } };
  let answer: 'mhm' | 'none' = 'mhm';
  const { s, out } = setup([], { clips: lib as never, backchannel: async () => answer });
  await s.backchannel('und dann bin ich zu dem Laden gegangen', () => true);
  assert.deepEqual(kinds, [], 'Raum zu: nichts');
  s.open();
  await s.backchannel('und dann bin ich zu dem Laden gegangen', () => true);
  await s.backchannel('und da stand dann dieser Typ', () => true);
  assert.deepEqual(kinds, ['mhm'], 'zweiter binnen 5 s fällt weg');
  assert.equal(out.filter((m) => m.type === 'rem:clip').length, 1);
  const s2 = setup([], { clips: lib as never, backchannel: async () => answer });
  s2.s.open();
  await s2.s.backchannel('sag Pinterest Scraper: mach die Tests', () => true);
  await s2.s.backchannel('und da stand dann dieser Typ', () => false);
  answer = 'none';
  await s2.s.backchannel('und da stand dann dieser Typ', () => true);
  assert.equal(s2.out.filter((m) => m.type === 'rem:clip').length, 0);
});

test('Laut in ihrer Antwort: *lacht* spielt einen echten Lach-Clip statt „Haha…“ zu sprechen', async () => {
  const synthed: string[] = [];
  const { s, out } = setup([[{ type: 'text', delta: 'Echt jetzt? *lacht* Du bist verrückt.' }]], {
    clips: clipLib() as never,
    synth: async (text) => { synthed.push(text); return { audio: Buffer.from(text), ms: 500, envelope: [0.5] }; },
  });
  s.open(); s.hear('ich hab den Kühlschrank angeschrien');
  await done(out);
  const texts = out.filter((m) => m.type === 'rem:speech').map((m) => (m.payload as { text: string; audio: string }));
  const laugh = texts.find((p) => p.text === 'Hihi.');
  assert.ok(laugh, JSON.stringify(texts.map((t) => t.text)));
  assert.equal(Buffer.from(laugh.audio, 'base64').toString(), 'wav-la');
  assert.ok(!synthed.some((t) => /haha/i.test(t)), synthed.join(' | '));
});

test('Laut ohne passenden Clip: wie bisher als gesprochener Laut', async () => {
  const synthed: string[] = [];
  const { s, out } = setup([[{ type: 'text', delta: 'Na gut. *seufzt* Dann eben morgen.' }]], {
    clips: clipLib() as never,
    synth: async (text) => { synthed.push(text); return { audio: Buffer.from(text), ms: 500, envelope: [0.5] }; },
  });
  s.open(); s.hear('heute nicht mehr');
  await done(out);
  assert.ok(synthed.some((t) => /ha+ch/i.test(t)), synthed.join(' | '));
});

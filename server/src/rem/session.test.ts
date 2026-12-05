import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemSession, type RemOut, type RemDeps } from './session';
import { TerminalBoard } from './terminals';
import { RemMemory } from './memory';
import { LlmOffline, type ChatMsg, type LlmEvent } from './llm';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';

type Round = LlmEvent[] | Error;

function setup(rounds: Round[], over: Partial<RemDeps> = {}) {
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
    toolBase: { board, readRecap: async () => 'x', screen: async () => null, press: () => true, paste: async () => true, peerAction: () => {} },
    ...over,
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
  assert.deepEqual(said, ['siebenundzwanzig Tests grün.']);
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

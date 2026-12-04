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
  const deps: RemDeps = {
    send: (m) => out.push(m),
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
  return { s, out, seen, board };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const speech = (out: RemOut[]) => out.filter((m) => m.type === 'rem:speech').map((m) => m.payload as { seq: number; text: string; last: boolean; lang: string });

test('zwei Sätze → zwei Stücke der Reihe nach, dann ein Schluss-Stück', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Привет! Da bist ' }, { type: 'text', delta: 'du ja.' }]]);
  s.open(); s.hear('hallo'); await settle();
  assert.deepEqual(speech(out).map((p) => [p.seq, p.text, p.last, p.lang]), [[0, 'Привет!', false, 'russian'], [1, 'Da bist du ja.', false, 'german'], [2, '', true, 'german']]);
});

test('Links werden nicht gesprochen, sondern als Quellen geschickt', async () => {
  const { s, out } = setup([[{ type: 'text', delta: 'Hier ist was: https://qwen.ai/live. Schau mal.' }]]);
  s.open(); s.hear('such mal'); await settle();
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
  s.open(); s.hear('hallo'); await settle();
  assert.ok(out.some((m) => m.type === 'rem:state' && (m.payload as { state: string }).state === 'sleep'));
  assert.match(String((out.find((m) => m.type === 'rem:text')?.payload as { text: string })?.text), /LM Studio/);
});

test('Werkzeug-Aufruf → Ergebnis geht in die zweite Runde', async () => {
  const { s, seen } = setup([[{ type: 'tools', calls: [{ id: 'c1', name: 'terminals', args: '{}' }] }], [{ type: 'text', delta: 'Alles ruhig.' }]]);
  s.open(); s.hear('was läuft?'); await settle();
  const second = seen[1];
  assert.equal(second[second.length - 1].role, 'tool');
  assert.match(second[second.length - 1].content, /Pinterest Scraper/);
});

test('Ereignis während eines Zugs wird danach gesprochen', async () => {
  const { s, out, board } = setup([[{ type: 'text', delta: 'Erster Satz. ' }, { type: 'text', delta: 'Zweiter Satz.' }]]);
  s.open(); s.hear('hallo');
  board.noteActivity('p1', { task: 'Parser', state: 'working' });
  board.noteActivity('p1', { task: 'Parser', state: 'done' });
  await settle();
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

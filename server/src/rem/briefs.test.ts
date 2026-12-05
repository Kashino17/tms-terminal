import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalBriefs, SETTLE_MS, REFRESH_MS } from './briefs';

function setup() {
  let now = 0;
  const v: Record<string, number> = { a: 1, b: 1 };
  const asked: string[] = [];
  const b = new TerminalBriefs({
    sessions: () => Object.keys(v),
    version: (id) => v[id] ?? null,
    name: (id) => id.toUpperCase(),
    source: async (id) => `log ${id} v${v[id]}`,
    summarize: async (name, text) => { asked.push(`${name}:${text}`); return `**${name}** hat ${text}.`; },
    now: () => now,
    log: () => {},
  });
  const flush = () => new Promise((r) => setImmediate(r));
  return { b, v, asked, tick: async (ms = 0) => { now += ms; b.tick(); await flush(); await flush(); } };
}

test('Lagebild: erst wenn der Bildschirm 3 s ruhig ist, eins nach dem anderen, ohne Markdown', async () => {
  const { b, asked, tick } = setup();
  await tick();
  assert.deepEqual(asked, [], 'gerade gesehen: noch nicht ruhig');
  await tick(SETTLE_MS);
  await tick(0);
  assert.deepEqual(asked, ['A:log a v1', 'B:log b v1']);
  assert.equal(b.get('a'), 'A hat log a v1.');
});

test('Lagebild: neue Ausgabe → neu, sobald ruhig; arbeitet es durchgehend, spätestens jede Minute; gleich bleibt gleich', async () => {
  const { v, asked, tick } = setup();
  await tick(); await tick(SETTLE_MS); await tick(0);
  asked.length = 0;
  await tick(SETTLE_MS);
  assert.deepEqual(asked, [], 'nichts Neues');
  // a keeps working: a new version every second
  for (let i = 0; i < 10; i++) { v.a++; await tick(1000); }
  assert.deepEqual(asked, [], 'arbeitet: noch keine Minute');
  for (let i = 0; i < 55; i++) { v.a++; await tick(1000); }
  assert.equal(asked.length, 1, 'nach einer Minute Arbeit einmal');
  assert.match(asked[0], /^A:/);
});

test('Lagebild: Terminal weg → Stand weg; Fehler → nicht jede Runde neu fragen', async () => {
  let fail = true;
  let now = 0;
  const v: Record<string, number> = { a: 1 };
  let calls = 0;
  const b = new TerminalBriefs({
    sessions: () => Object.keys(v), version: (id) => v[id] ?? null, name: (id) => id,
    source: async () => 'x', summarize: async () => { calls++; if (fail) throw new Error('offline'); return 'ok'; },
    now: () => now, log: () => {},
  });
  const flush = () => new Promise((r) => setImmediate(r));
  const tick = async (ms = 0) => { now += ms; b.tick(); await flush(); await flush(); };
  await tick(); await tick(SETTLE_MS); await tick(1500); await tick(1500);
  assert.equal(calls, 1);
  fail = false; v.a++; await tick(); await tick(SETTLE_MS);
  assert.equal(b.get('a'), 'ok');
  delete v.a; await tick(REFRESH_MS);
  assert.equal(b.get('a'), null);
});

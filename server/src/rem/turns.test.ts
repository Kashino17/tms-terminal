import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTurns, isUnfinished, type TurnEvent } from './turns';

const F = 32; // ms per Silero frame
/** n frames of probability p, fed one frame at a time; returns every event with its frame index. */
function run(t: ReturnType<typeof createTurns>, plan: Array<[number, number]>, from = 0) {
  const evs: Array<TurnEvent & { frame: number }> = [];
  let i = from;
  for (const [p, n] of plan) for (let k = 0; k < n; k++, i++) for (const e of t.feed([p], i * F)) evs.push({ ...e, frame: i });
  return evs;
}

test('Start nach 200 ms über 0,5, mit 300 ms Vorlauf', () => {
  const evs = run(createTurns(), [[0.1, 40], [0.9, 10]]);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'start');
  assert.equal((evs[0] as { fromMs: number }).fromMs, 40 * F - 300);
  assert.equal(evs[0].frame, 40 + 6, '7. Sprach-Rahmen (≥ 200 ms)');
});

test('Vorlauf nie vor 0', () => {
  const evs = run(createTurns(), [[0.9, 10]]);
  assert.equal((evs[0] as { fromMs: number }).fromMs, 0);
});

test('Ende nach 600 ms unter 0,35', () => {
  const evs = run(createTurns(), [[0.1, 5], [0.9, 30], [0.1, 30]]);
  const end = evs.find((e) => e.type === 'end') as { atMs: number; by: string; frame: number };
  assert.equal(end.by, 'pause');
  assert.equal(end.frame, 35 + Math.ceil(600 / F) - 1);
});

test('Werte zwischen 0,35 und 0,5 halten die Äußerung offen', () => {
  const evs = run(createTurns(), [[0.9, 10], [0.4, 40], [0.1, 5]]);
  assert.ok(!evs.some((e) => e.type === 'end'));
});

test('unfertiger Text verlängert auf 1,5 s', () => {
  const t = createTurns();
  run(t, [[0.9, 30]]);
  t.setText('Und dann schau mal bei');
  const evs = run(t, [[0.1, 60]], 30);
  const end = evs.find((e) => e.type === 'end') as { frame: number };
  assert.ok(end, 'endet trotzdem');
  assert.equal(end.frame, 30 + Math.ceil(1500 / F) - 1);
});

test('kurze Spitzen (< 200 ms) starten nichts', () => {
  const evs = run(createTurns(), [[0.9, 5], [0.1, 20], [0.9, 6], [0.1, 20]]);
  assert.deepEqual(evs, []);
});

test('Kappe 60 s', () => {
  const evs = run(createTurns(), [[0.9, Math.ceil(61_000 / F)]]);
  const end = evs.find((e) => e.type === 'end') as { by: string };
  assert.equal(end.by, 'cap');
});

test('endNow beendet sofort (Halten losgelassen) — ohne Sprache kein Ende', () => {
  const t = createTurns();
  assert.deepEqual(t.endNow(100), [], 'nichts gesprochen → nichts');
  run(t, [[0.9, 10]]);
  assert.deepEqual(t.endNow(400), [{ type: 'end', atMs: 400, by: 'ptt' }]);
  assert.deepEqual(t.endNow(500), [], 'schon zu');
});

test('nach dem Ende startet die nächste Äußerung neu', () => {
  const evs = run(createTurns(), [[0.9, 10], [0.1, 20], [0.9, 10]]);
  assert.deepEqual(evs.map((e) => e.type), ['start', 'end', 'start']);
});

test('isUnfinished', () => {
  assert.equal(isUnfinished('Was läuft bei Improve LP?'), false);
  assert.equal(isUnfinished('Schau mal bei und'), true);
  assert.equal(isUnfinished('ähm'), true);
  assert.equal(isUnfinished('Ja, also.'), false);
  assert.equal(isUnfinished('Sag ihm, er soll weitermachen, aber'), true);
  assert.equal(isUnfinished(''), false, 'noch kein Text hält nichts auf');
});

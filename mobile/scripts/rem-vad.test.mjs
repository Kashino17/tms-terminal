/**
 * Rem Live hört zu, bis der Nutzer eine Pause macht. Der Pegel kommt alle
 * ~100 ms aus expo-av (Metering, dBFS). Diese Tests legen fest, wann eine
 * Äußerung beginnt und endet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVad } from '../src/season2/rem/vad.core.mjs';

/** Feeds [db, ms] spans in 100 ms steps; returns the events with their time. */
function run(vad, spans) {
  const ev = []; let t = 0;
  for (const [db, ms] of spans) for (let i = 0; i < ms; i += 100) { const e = vad.feed(db, t); if (e) ev.push([e, t]); t += 100; }
  return ev;
}

test('Rauschen bei −60 dB startet nie eine Äußerung', () => {
  assert.deepEqual(run(createVad(), [[-60, 5000]]), []);
});

test('300 ms Sprache, dann 1 s Stille → Start, dann Ende nach der Pause', () => {
  const ev = run(createVad(), [[-60, 500], [-25, 300], [-60, 1000]]);
  assert.deepEqual(ev.map((e) => e[0]), ['speech-start', 'speech-end']);
  assert.ok(ev[1][1] >= 800 + 900 - 100, `Ende erst nach ~900 ms Stille (war ${ev[1][1]})`);
});

test('150 ms Knacken ist keine Äußerung', () => {
  assert.deepEqual(run(createVad(), [[-60, 500], [-20, 150], [-60, 2000]]), []);
});

test('kurze Atempause mitten im Satz beendet nichts', () => {
  const ev = run(createVad(), [[-25, 800], [-60, 500], [-25, 800], [-60, 1200]]);
  assert.deepEqual(ev.map((e) => e[0]), ['speech-start', 'speech-end']);
});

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

test('micWanted: Mikro offen, solange Rem zuhört — auch wenn ihr Kopf schläft (LM Studio aus)', async () => {
  const { micWanted } = await import('../src/season2/rem/vad.core.mjs');
  const base = { open: true, muted: false, playing: false, server: 'listen', connected: true };
  assert.equal(micWanted(base), true);
  assert.equal(micWanted({ ...base, server: 'sleep' }), true, 'sonst kann man sie nach dem Einschalten von LM Studio nicht mehr ansprechen');
  for (const server of ['think', 'speak', 'wait']) assert.equal(micWanted({ ...base, server }), false, server);
  assert.equal(micWanted({ ...base, playing: true }), false, 'nie während sie spricht (Echo)');
  assert.equal(micWanted({ ...base, muted: true }), false);
  assert.equal(micWanted({ ...base, open: false }), false);
  assert.equal(micWanted({ ...base, connected: false }), false);
});

// ── Android meldet den SPITZENwert jedes 100-ms-Fensters: Raumrauschen liegt
// dort bei −45…−35 dB. Feste Schwellen hielten das für Sprache (Fold, 05.12.:
// Aufnahme lief bis zur 45-s-Kappe). Die Schwellen lernen das Rauschen.

/** Peaky room noise around `base` dB (±3), as the Android meter reports it. */
function noise(base, ms) { const out = []; for (let i = 0; i < ms; i += 100) out.push([base + ((i / 100) % 3 === 0 ? 3 : (i / 100) % 3 === 1 ? -3 : 0), 100]); return out; }

test('lautes Raumrauschen um −38 dB ist keine Äußerung', () => {
  assert.deepEqual(run(createVad(), noise(-38, 6000)), []);
});

test('Sprache über lautem Rauschen: Start, und Ende nach der Pause', () => {
  const ev = run(createVad(), [...noise(-38, 3000), [-16, 400], [-20, 400], [-14, 600], ...noise(-38, 1500)]);
  assert.deepEqual(ev.map((e) => e[0]), ['speech-start', 'speech-end']);
  assert.ok(ev[1][1] <= 3000 + 1400 + 1200, `Ende kurz nach der Pause (war ${ev[1][1]})`);
});

test('Fehlwerte −160 (erster Android-Messwert) verstellen das Rauschen nicht', () => {
  const ev = run(createVad(), [[-160, 200], ...noise(-38, 2000), [-15, 600], ...noise(-38, 1500)]);
  assert.deepEqual(ev.map((e) => e[0]), ['speech-start', 'speech-end']);
});

test('das gelernte Rauschen überlebt den Neustart der Aufnahme (reset)', () => {
  const vad = createVad();
  run(vad, noise(-38, 3000));
  vad.reset();
  assert.deepEqual(run(vad, noise(-38, 3000)), [], 'nach reset kein Fehlstart im selben Raum');
});

test('stats(): gelerntes Rauschen und Sprachpegel fürs Server-Protokoll', () => {
  const vad = createVad();
  run(vad, [...noise(-38, 3000), [-15, 800]]);
  const st = vad.stats();
  assert.ok(st.floor > -42 && st.floor < -34, `floor ${st.floor}`);
  assert.ok(st.speech > -20, `speech ${st.speech}`);
});

test('micWanted: minimiert (Blase) hört Rem nicht zu — sonst blockiert ihr Mikro das Terminal-Diktat', async () => {
  const { micWanted } = await import('../src/season2/rem/vad.core.mjs');
  const base = { open: true, muted: false, playing: false, server: 'listen', connected: true };
  assert.equal(micWanted({ ...base, minimized: true }), false);
  assert.equal(micWanted({ ...base, minimized: false }), true);
});

// Echte Fold-Aufnahme vom 05.12. (Spitzenpegel je 100 ms aus der Server-Kopie):
// lauter Raum, Android-Verstärkung hebt das Rauschen in Pausen auf ~−17 dB,
// die Stimme liegt nur ~10 dB drüber. Der Nutzer sagte seinen Satz bei ~8 s,
// bekam keine Antwort und wiederholte ihn bei ~15 s — die Aufnahme endete erst nach 17 s.
test('echte Fold-Aufnahme: der erste Satz endet vor der Wiederholung', async () => {
  const { readFileSync } = await import('node:fs');
  const meter = JSON.parse(readFileSync(new URL('./fixtures/rem-fold-meter.json', import.meta.url), 'utf8'))['rem-mx9qscsoom3g84'];
  const vad = createVad();
  const ev = [];
  meter.forEach((db, i) => { const e = vad.feed(db, i * 100); if (e) ev.push([e, i]); });
  const starts = ev.filter((e) => e[0] === 'speech-start');
  const firstEnd = ev.find((e) => e[0] === 'speech-end');
  assert.ok(firstEnd && firstEnd[1] < 140, `erstes Ende vor der Wiederholung (bei ~15 s): ${JSON.stringify(ev)}`);
  assert.ok(starts.length >= 2 && starts[0][1] >= 60, `zwei Äußerungen, keine vor ~7 s: ${JSON.stringify(ev)}`);
});

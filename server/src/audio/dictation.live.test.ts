/**
 * Live text while dictating (like Claude's input bar): `dictation:partial` carries
 * what was said so far — only for recordings that asked for it (setLive).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { DictationManager, DictationDeps, DictationEvent } from './dictation';
import type { PcmStream } from './adts-pcm';

const RATE = 16000;
const SAMPLES_PER_BYTE = RATE / 10;   // 1 byte = 0.1 s; value 1 = speech, 0 = silence

function fakePcm(): PcmStream {
  let raw = Buffer.alloc(0);
  return {
    push(b: Buffer) { raw = Buffer.concat([raw, b]); },
    async samples() {
      const out = new Float32Array(raw.length * SAMPLES_PER_BYTE);
      for (let i = 0; i < raw.length; i++) if (raw[i]) out.fill(0.3, i * SAMPLES_PER_BYTE, (i + 1) * SAMPLES_PER_BYTE);
      return out;
    },
    get bytes() { return raw.length; },
    release() { raw = Buffer.alloc(0); },
  };
}

function setup() {
  const clock = { t: 0 };
  const calls: number[] = [];
  const deps: DictationDeps = {
    decode: async () => new Float32Array(0),
    openPcm: () => fakePcm(),
    transcribeWav: async (b64) => { const secs = (Buffer.from(b64, 'base64').length - 44) / 2 / RATE; calls.push(Math.round(secs * 10) / 10); return `w${calls.length}`; },
    now: () => clock.t,
    log: () => {},
  };
  const mgr = new DictationManager(deps, { decodeThrottleMs: 0, heartbeatMs: 60_000 });
  const events: DictationEvent[] = [];
  const sink = (e: DictationEvent) => { events.push(e); };
  const partials = () => events.filter((e) => e.type === 'dictation:partial').map((e) => (e as { text: string }).text);
  return { mgr, clock, calls, sink, partials };
}
// Speech like real speech: a short gap now and then (0.1 s, no pause) — never one flat level.
const speech = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i % 5 === 4 ? 0 : 1)));
const quiet = (n: number) => Buffer.alloc(n, 0);

test('live: was bisher gesagt wurde, kommt während der Aufnahme', async () => {
  const h = setup();
  h.mgr.start('d1', 'adts', h.sink);
  h.mgr.setLive('d1');
  h.mgr.chunk('d1', 0, speech(15), h.sink);
  await h.mgr.idle('d1');
  assert.deepEqual(h.partials(), ['w1']);
});

test('ohne setLive: kein Zwischentext, kein Mehraufwand', async () => {
  const h = setup();
  h.mgr.start('d1', 'adts', h.sink);
  h.mgr.chunk('d1', 0, speech(15), h.sink);
  await h.mgr.idle('d1');
  assert.deepEqual(h.partials(), []);
  assert.deepEqual(h.calls, []);
});

test('live: höchstens alle 1,2 s, und nur wenn neue Sprache kam', async () => {
  const h = setup();
  h.mgr.start('d1', 'adts', h.sink); h.mgr.setLive('d1');
  h.mgr.chunk('d1', 0, speech(15), h.sink);
  await h.mgr.idle('d1');
  h.clock.t = 500;
  h.mgr.chunk('d1', 15, speech(10), h.sink);
  await h.mgr.idle('d1');
  assert.equal(h.partials().length, 1, 'zu früh');
  h.clock.t = 1300;
  h.mgr.chunk('d1', 25, speech(5), h.sink);
  await h.mgr.idle('d1');
  assert.equal(h.partials().length, 2);
});

test('live: Stille allein wird nie transkribiert (kein „Untertitel im Auftrag …“)', async () => {
  const h = setup();
  h.mgr.start('d1', 'adts', h.sink); h.mgr.setLive('d1');
  h.mgr.chunk('d1', 0, quiet(30), h.sink);
  await h.mgr.idle('d1');
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.partials(), []);
});

test('live: an einer Pause wird eingefroren, danach nur noch das kurze Ende transkribiert', async () => {
  const h = setup();
  h.mgr.start('d1', 'adts', h.sink); h.mgr.setLive('d1');
  // 5 s speech, 0.6 s pause, 2 s speech
  h.mgr.chunk('d1', 0, Buffer.concat([speech(50), quiet(6), speech(20)]), h.sink);
  await h.mgr.idle('d1');
  assert.deepEqual(h.partials(), ['w1 w2']);
  // the frozen part (≈5.3 s) and the short tail (≈2.3 s) — never the whole 7.6 s
  assert.ok(h.calls.every((s) => s < 6), JSON.stringify(h.calls));
  h.clock.t = 2000;
  h.mgr.chunk('d1', 76, speech(10), h.sink);
  await h.mgr.idle('d1');
  // later passes leave the frozen part alone: one call for the new tail
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.partials().at(-1), 'w1 w3');
});

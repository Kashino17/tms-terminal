import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { VadSidecar, vadAvailable, VAD_FRAME } from './vad';

/** 16-bit mono PCM wav → float32 (the dictation captures are written that way). */
function readWav16(file: string): Float32Array {
  const b = fs.readFileSync(file);
  let at = 12;
  while (at + 8 <= b.length && b.toString('ascii', at, at + 4) !== 'data') at += 8 + b.readUInt32LE(at + 4);
  const n = b.readUInt32LE(at + 4) / 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(at + 8 + i * 2) / 32768;
  return out;
}

// Real Fold audio stays OUT of git (the user's voice and bystanders): read the local capture.
const CAPTURES = path.join(os.homedir(), '.tms-terminal', 'dictation-captures');
const FOLD_17S = fs.existsSync(CAPTURES) ? fs.readdirSync(CAPTURES).find((f) => f.endsWith('rem-mx9qscsoom3g84.wav')) : undefined;
const skip = !vadAvailable() ? 'Silero nicht im .venv-mlx' : false;

test('Silero: echte Fold-Aufnahme (lauter Raum) — der Satz ist Sprache, das Raumrauschen nicht', { skip: skip || (!FOLD_17S && 'keine Fold-Aufnahme lokal') }, async () => {
  const vad = new VadSidecar();
  try {
    const samples = readWav16(path.join(CAPTURES, FOLD_17S!));
    const p = await vad.probs('t', samples);
    assert.equal(p.length, Math.floor(samples.length / VAD_FRAME));
    const at = (s: number) => Math.max(...p.slice(Math.floor((s * 1000) / 32), Math.floor(((s + 0.5) * 1000) / 32)));
    assert.ok(at(8.0) > 0.5, `erster Satz (7,6–9,2 s): ${at(8.0)}`);
    assert.ok(at(3.0) < 0.35, `Rauschen davor: ${at(3.0)}`);
    assert.ok(at(12.0) < 0.35, `Pause zwischen den Sätzen: ${at(12.0)}`);
  } finally { vad.dispose(); }
});

test('Rest unter 512 Samples wartet je Strom auf den nächsten Aufruf', { skip }, async () => {
  const vad = new VadSidecar();
  try {
    assert.equal((await vad.probs('a', new Float32Array(700))).length, 1);
    assert.equal((await vad.probs('b', new Float32Array(100))).length, 0, 'anderer Strom, eigener Rest');
    assert.equal((await vad.probs('a', new Float32Array(324))).length, 1, '188 + 324 = 512');
    vad.reset('a');
    assert.equal((await vad.probs('a', new Float32Array(500))).length, 0, 'nach reset kein alter Rest');
  } finally { vad.dispose(); }
});

test('kaputtes Python → probs scheitert mit „vad down“ statt zu hängen', async () => {
  const vad = new VadSidecar({ python: '/nonexistent/python3' });
  try {
    await assert.rejects(vad.probs('a', new Float32Array(512)), /vad down/);
  } finally { vad.dispose(); }
});

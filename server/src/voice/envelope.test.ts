import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lipEnvelope } from './envelope';

function pcmOf(samples: number[]): Buffer {
  const b = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => b.writeInt16LE(Math.round(v * 32767), i * 2));
  return b;
}

test('lipEnvelope: Stille gibt einen geschlossenen Mund', () => {
  const env = lipEnvelope(pcmOf(new Array(24000).fill(0)), 24000);
  assert.equal(env.length, 50);
  assert.ok(env.every((v) => v === 0));
});

test('lipEnvelope: gleichmäßig lauter Ton öffnet den Mund ganz', () => {
  const rate = 24000;
  const s = Array.from({ length: rate }, (_, i) => 0.5 * Math.sin((i / rate) * 2 * Math.PI * 220));
  const env = lipEnvelope(pcmOf(s), rate);
  assert.equal(env.length, 50);
  assert.ok(env.every((v) => v > 0.9 && v <= 1), env.slice(0, 5).join(','));
});

test('lipEnvelope: angefangene Schritte zählen mit (Länge = ceil(ms/20))', () => {
  assert.equal(lipEnvelope(pcmOf(new Array(24000 + 100).fill(0)), 24000).length, 51);
});

test('lipEnvelope: leiser Teil bleibt leiser als lauter Teil', () => {
  const rate = 24000;
  const s = Array.from({ length: rate }, (_, i) => (i < rate / 2 ? 0.05 : 0.6) * Math.sin((i / rate) * 2 * Math.PI * 220));
  const env = lipEnvelope(pcmOf(s), rate);
  assert.ok(env[5] < 0.2 && env[45] > 0.9);
});

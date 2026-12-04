import test from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { plan, modelForMemory, modelReady } = require('../../bin/provision.js');

const all = { supported: true, uv: true, ffmpeg: true, whisperVenv: true, whisperModel: true, wantVoice: true, voiceVenv: true, voiceModel: true };
const none = { supported: true, uv: false, ffmpeg: false, whisperVenv: false, whisperModel: false, wantVoice: true, voiceVenv: false, voiceModel: false };

test('frischer Mac: alles, in einer Reihenfolge, die aufeinander aufbaut', () => {
  assert.deepStrictEqual(plan(none), ['uv', 'whisperVenv', 'ffmpeg', 'whisperModel', 'voiceVenv', 'voiceModel']);
});

test('alles da: nichts zu tun', () => assert.deepStrictEqual(plan(all), []));

test('nur das Modell fehlt: nur das Modell', () => {
  assert.deepStrictEqual(plan({ ...all, whisperModel: false, uv: false }), ['whisperModel']);
});

test('ohne eigene Stimmaufnahme wird keine Stimme geladen', () => {
  assert.deepStrictEqual(plan({ ...all, wantVoice: false, voiceVenv: false, voiceModel: false }), []);
});

test('Windows / Intel-Mac: nichts', () => assert.deepStrictEqual(plan({ supported: false }), []));

test('Modell nach Arbeitsspeicher', () => {
  const GB = 1024 ** 3;
  assert.match(modelForMemory(8 * GB).repo, /turbo/);
  assert.match(modelForMemory(16 * GB).repo, /large-v3-mlx/);
  assert.match(modelForMemory(128 * GB).repo, /large-v3-mlx/);
});

test('abgebrochener Download zählt nicht als da', () => {
  const hub = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const snap = path.join(hub, 'models--a--b', 'snapshots', 'x');
  fs.mkdirSync(snap, { recursive: true });
  fs.writeFileSync(path.join(snap, 'config.json'), '{}');
  assert.strictEqual(modelReady('a/b', 'weights.npz', hub), false);
  fs.symlinkSync(path.join(hub, 'fehlt'), path.join(snap, 'weights.npz')); // Verweis ins Leere
  assert.strictEqual(modelReady('a/b', 'weights.npz', hub), false);
  fs.unlinkSync(path.join(snap, 'weights.npz'));
  fs.writeFileSync(path.join(snap, 'weights.npz'), 'x');
  assert.strictEqual(modelReady('a/b', 'weights.npz', hub), true);
});

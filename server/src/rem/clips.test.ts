import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ClipLibrary, type Clip } from './clips';

function lib(clips: Array<Omit<Clip, 'file'>>): { l: ClipLibrary; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rem-clips-'));
  const index: Clip[] = clips.map((c) => ({ ...c, file: `${c.id}.wav` }));
  for (const c of index) fs.writeFileSync(path.join(dir, c.file), Buffer.from(`RIFF-${c.id}`));
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  const l = new ClipLibrary(dir); l.load();
  return { l, dir };
}

test('ClipLibrary: lädt den Index, gibt Ton je Clip', () => {
  const { l } = lib([{ id: 's1', kind: 'sorry', text: 'Oh – sorry, sag du.', ms: 900 }]);
  assert.equal(l.all().length, 1);
  assert.equal(l.audio('s1')?.toString(), 'RIFF-s1');
  assert.equal(l.audio('nope'), null);
});

test('ClipLibrary.pick: nie zweimal hintereinander derselbe Clip einer Art', () => {
  const { l } = lib([{ id: 'm1', kind: 'mhm', text: 'Mhm.', ms: 400 }, { id: 'm2', kind: 'mhm', text: 'Mhm-hm.', ms: 500 }, { id: 'm3', kind: 'mhm', text: 'Hm.', ms: 300 }]);
  let prev = '';
  for (let i = 0; i < 30; i++) { const c = l.pick('mhm'); assert.ok(c); assert.notEqual(c.id, prev); prev = c.id; }
});

test('ClipLibrary: unbekannte Art → null; fehlender Ordner → leer, kein Fehler', () => {
  const { l } = lib([{ id: 'm1', kind: 'mhm', text: 'Mhm.', ms: 400 }]);
  assert.equal(l.pick('wow'), null);
  const empty = new ClipLibrary(path.join(os.tmpdir(), 'gibt-es-nicht-' + process.pid));
  empty.load();
  assert.deepEqual(empty.all(), []);
  assert.equal(empty.pick('mhm'), null);
});

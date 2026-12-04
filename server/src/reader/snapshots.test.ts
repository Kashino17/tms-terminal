import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Snapshots } from './snapshots';

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'tms-snap-'));

test('Schnappschüsse: Befehls-Änderungen, neu, gelöscht, verschachteltes Repo stört nicht', async () => {
  const root = tmp(); const base = tmp();
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/a.ts'), 'eins\nzwei\ndrei\n');
  fs.writeFileSync(path.join(root, 'src/b.ts'), 'weg\n');
  fs.mkdirSync(path.join(root, 'node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules/x/i.js'), 'ignoriert\n');
  // a nested repository shows up as a folder in ls-files — it must not break the snapshot
  fs.mkdirSync(path.join(root, 'sub'));
  execFileSync('git', ['init', '-q'], { cwd: path.join(root, 'sub') });
  fs.writeFileSync(path.join(root, 'sub/s.txt'), 's\n');
  const snaps = new Snapshots(base);
  const a = await snaps.snapshot(root);
  assert.ok(a, 'erster Schnappschuss');
  fs.writeFileSync(path.join(root, 'src/a.ts'), 'eins\nZWEI\ndrei\n');
  fs.writeFileSync(path.join(root, 'src/c.ts'), 'neu\n');
  fs.rmSync(path.join(root, 'src/b.ts'));
  const b = await snaps.snapshot(root);
  assert.ok(b && b.tree !== a!.tree);
  const files = await snaps.diff(root, a!.tree, b!.tree);
  assert.deepEqual(files.map((f) => [f.path, f.status]).sort(), [['src/a.ts', 'M'], ['src/b.ts', 'D'], ['src/c.ts', 'A']]);
  assert.deepEqual(files.find((f) => f.path === 'src/a.ts')!.hunks[0].lines, [' eins', '-zwei', '+ZWEI', ' drei']);
  // nothing changed: the same snapshot again
  const c = await snaps.snapshot(root);
  assert.equal(c!.tree, b!.tree);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(base, { recursive: true, force: true });
});

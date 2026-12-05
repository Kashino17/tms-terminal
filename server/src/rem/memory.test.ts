import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { RemMemory } from './memory';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rem-mem-')), 'rem', 'history.json');

test('RemMemory: behält die letzten 40 Nachrichten und übersteht einen Neustart', async () => {
  const file = tmp();
  const m = new RemMemory(file);
  for (let i = 0; i < 50; i++) m.add({ role: i % 2 ? 'assistant' : 'user', content: `n${i}` });
  await m.save();
  const again = new RemMemory(file).load();
  assert.equal(again.length, 40);
  assert.equal(again[0].content, 'n10');
  assert.equal(again[39].content, 'n49');
});

test('RemMemory: Werkzeug-Nachrichten werden nicht gespeichert', async () => {
  const file = tmp();
  const m = new RemMemory(file);
  m.add({ role: 'user', content: 'hi' }, { role: 'assistant', content: '', tool_calls: [{ id: 'a', name: 'terminals', args: '{}' }] }, { role: 'tool', content: '[]', tool_call_id: 'a' }, { role: 'assistant', content: 'Alles ruhig.' });
  assert.deepEqual(m.load().map((x) => x.content), ['hi', 'Alles ruhig.']);
});

test('RemMemory: kaputte Datei → leeres Gedächtnis statt Absturz', () => {
  const file = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{kaputt');
  assert.deepEqual(new RemMemory(file).load(), []);
});

test('RemMemory: speichert von selbst — das Gespräch übersteht einen Server-Neustart ohne save()', async () => {
  const file = tmp();
  const m = new RemMemory(file, 5);
  m.add({ role: 'user', content: 'Merk dir das' }, { role: 'assistant', content: 'Gemerkt.' });
  // The save is debounced; under a loaded test run it may land later than 80 ms — wait up to 1 s.
  const read = () => new RemMemory(file).load().map((x) => x.content);
  for (let i = 0; i < 50 && read().length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(read(), ['Merk dir das', 'Gemerkt.']);
});

test('RemMemory: Gedächtnis aus einem alten Charakter (oder alte Datei ohne Stempel) wird nicht übernommen', async () => {
  const file = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([{ role: 'assistant', content: 'Ich bin nur Bits und Bytes.' }]));
  assert.deepEqual(new RemMemory(file).load(), [], 'alte Datei ohne Stempel');
  const a = new RemMemory(file, 1000, 'alt');
  a.add({ role: 'user', content: 'hi' });
  await a.save();
  assert.equal(new RemMemory(file, 1000, 'alt').load().length, 1, 'gleicher Charakter: bleibt');
  assert.deepEqual(new RemMemory(file, 1000, 'neu').load(), [], 'neuer Charakter: frisch');
});

test('RemMemory: clear() vergisst alles, auch nach einem Neustart', async () => {
  const file = tmp();
  const m = new RemMemory(file);
  m.add({ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' });
  m.clear();
  await m.save();
  assert.deepEqual(m.load(), []);
  assert.deepEqual(new RemMemory(file).load(), []);
});

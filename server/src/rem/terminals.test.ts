import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalBoard, type RemTerminal } from './terminals';
import type { PromptClass } from '../notifications/prompt.classifier';

const perm: PromptClass = { kind: 'permission', key: '\r', question: 'npm install sharp?', options: [{ n: 1, selected: true, text: 'Ja' }, { n: 2, selected: false, text: 'Nein' }] };
const ask: PromptClass = { kind: 'question', key: null, question: 'Wohin deployen?', options: [{ n: 1, selected: true, text: 'Preview' }, { n: 2, selected: false, text: 'Produktion' }] };

function board(titles: Record<string, string> = { a: 'Pinterest Scraper', b: 'Game Build', c: 'Game Server' }) {
  return new TerminalBoard({
    sessions: () => Object.keys(titles).map((id) => ({ id, processName: id === 'a' ? 'claude' : 'zsh' })),
    title: (id) => titles[id] ?? null,
    device: 'Mac',
  });
}

test('Zustand: Freigabe = wartet, Frage = fragt, Aktivität sonst, nichts = ruht', () => {
  const b = board();
  b.notePrompt('a', perm);
  b.notePrompt('b', ask);
  b.noteActivity('c', { task: 'baut', state: 'working' });
  const byId = Object.fromEntries(b.list().map((t) => [t.id, t]));
  assert.equal(byId.a.state, 'waiting');
  assert.deepEqual(byId.a.prompt, { kind: 'permission', question: 'npm install sharp?', options: ['Ja', 'Nein'] });
  assert.equal(byId.b.state, 'asking');
  assert.equal(byId.c.state, 'working');
  assert.equal(byId.c.line, 'baut');
  b.notePrompt('a', null);
  assert.equal(b.list().find((t) => t.id === 'a')!.state, 'idle');
  assert.equal(byId.a.cli, 'claude');
  assert.equal(byId.a.device, 'Mac');
});

test('onChange feuert nur bei einem echten Wechsel', () => {
  const b = board();
  const seen: Array<[string, string, string]> = [];
  b.onChange((t: RemTerminal, prev) => seen.push([t.id, prev, t.state]));
  b.noteActivity('a', { task: 'x', state: 'working' });
  b.noteActivity('a', { task: 'y', state: 'working' });
  b.noteActivity('a', { task: 'y', state: 'done' });
  assert.deepEqual(seen, [['a', 'idle', 'working'], ['a', 'working', 'done']]);
});

test('find: ID, Name ohne Groß/Klein, eindeutiger Teil — mehrdeutig gibt nichts', () => {
  const b = board();
  assert.equal(b.find('a')?.name, 'Pinterest Scraper');
  assert.equal(b.find('game build')?.id, 'b');
  assert.equal(b.find('pinterest')?.id, 'a');
  assert.equal(b.find('game'), null);
  assert.equal(b.find('nichts'), null);
});

test('Peers: Terminals anderer Geräte erscheinen mit ihrem Gerät und ersetzen den alten Stand', () => {
  const b = board({});
  const t7: RemTerminal = { id: 'w1', name: 'Terminal 7', device: 'Windows', cli: null, state: 'idle', line: '' };
  b.setPeers('Windows', [t7, { ...t7, id: 'w2', name: 'Game Build W', state: 'working' }]);
  assert.equal(b.list().length, 2);
  b.setPeers('Windows', [t7]);
  assert.deepEqual(b.list().map((t) => [t.id, t.device]), [['w1', 'Windows']]);
});

// Fold 05.12.: „Improved LP“ und „Improve, LP“ fanden „Improve LP“ nicht — Rem behauptete dann, es sei beendet.
test('find: verhörte Namen (Satzzeichen, ein Buchstabe daneben) treffen trotzdem', () => {
  const b = board({ a: 'Pinterest Scraper', b: 'Game Build', c: 'Game Server', d: 'Improve LP' });
  assert.equal(b.find('Improved LP')?.id, 'd');
  assert.equal(b.find('Improve, LP')?.id, 'd');
  assert.equal(b.find('improve-lp')?.id, 'd');
  assert.equal(b.find('Pinterest Scrapper')?.id, 'a');
  assert.equal(b.find('Game Bild')?.id, 'b');
  assert.equal(b.find('Game'), null, 'zwei Kandidaten gleich gut: nicht raten');
  assert.equal(b.find('Wetter App'), null, 'nichts Ähnliches');
});

test('closest: Kandidaten für eine Rückfrage, die ähnlichsten zuerst', () => {
  const b = board({ a: 'Pinterest Scraper', b: 'Game Build', c: 'Game Server' });
  assert.deepEqual(b.closest('Game').map((t) => t.name).sort(), ['Game Build', 'Game Server']);
});

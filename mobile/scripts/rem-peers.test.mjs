/**
 * Rem sitzt auf dem Mac und sieht nur dessen Terminals. Was auf anderen
 * Geräten (Windows-PC) läuft, weiß nur die App — sie fasst es aus den
 * Nachrichten dieser Geräte zusammen und reicht es Rem weiter.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPeerBook } from '../src/season2/rem/peers.core.mjs';

test('Titel, KI-Werkzeug und Aufgabe eines Windows-Terminals', () => {
  const b = createPeerBook();
  b.note('win', { type: 'terminal:titles', payload: { titles: { w1: 'Game Build' } } });
  b.note('win', { type: 'terminal:cli', payload: { clis: { w1: 'gemini' }, full: true } });
  b.note('win', { type: 'terminal:activity', payload: { activities: { w1: { task: 'baut Shader', state: 'working' } }, full: true } });
  assert.deepEqual(b.list('win', 'Windows-PC', ['w1']), [{ id: 'w1', name: 'Game Build', device: 'Windows-PC', cli: 'gemini', state: 'working', line: 'baut Shader' }]);
});

test('eine Freigabe-Frage macht das Terminal „wartet“, bis es wieder arbeitet', () => {
  const b = createPeerBook();
  b.note('win', { type: 'terminal:prompt_detected', sessionId: 'w1', payload: { snippet: 'Do you want to run npm install?\n❯ 1. Yes\n  2. No', kind: 'permission' } });
  const [t] = b.list('win', 'Windows-PC', ['w1']);
  assert.equal(t.state, 'waiting');
  assert.equal(t.prompt.kind, 'permission');
  assert.match(t.prompt.question, /npm install/);
  assert.deepEqual(t.prompt.options, ['Yes', 'No']);
  b.note('win', { type: 'terminal:activity', payload: { activities: { w1: { task: 'installiert', state: 'working' } } } });
  const [u] = b.list('win', 'Windows-PC', ['w1']);
  assert.equal(u.state, 'working');
  assert.equal(u.prompt, undefined);
});

test('ein Terminal ohne alles heißt wie seine Nummer und ruht; geschlossene fallen weg', () => {
  const b = createPeerBook();
  assert.deepEqual(b.list('win', 'Windows-PC', ['w9']), [{ id: 'w9', name: 'Terminal', device: 'Windows-PC', cli: null, state: 'idle', line: '' }]);
  b.note('win', { type: 'terminal:prompt_detected', sessionId: 'w9', payload: { snippet: 'Proceed? [y/N]', kind: 'confirm' } });
  b.forget('w9');
  assert.equal(b.list('win', 'Windows-PC', ['w9'])[0].state, 'idle');
});

test('Nachrichten eines Geräts landen nicht bei einem anderen', () => {
  const b = createPeerBook();
  b.note('win', { type: 'terminal:titles', payload: { titles: { w1: 'Game Build' } } });
  assert.equal(b.list('mac2', 'Laptop', ['w1'])[0].name, 'Terminal');
});

test('hasPrompt: gedrückt wird auf einem anderen Gerät nur, solange die Frage im Buch steht', () => {
  const b = createPeerBook();
  assert.equal(b.hasPrompt('w1'), false);
  b.note('win', { type: 'terminal:prompt_detected', sessionId: 'w1', payload: { snippet: 'Run it?\n1. Yes\n2. No', kind: 'permission' } });
  assert.equal(b.hasPrompt('w1'), true);
  b.note('win', { type: 'terminal:activity', payload: { activities: { w1: { task: 'x', state: 'working' } } } });
  assert.equal(b.hasPrompt('w1'), false, 'arbeitet wieder → Frage weg');
});

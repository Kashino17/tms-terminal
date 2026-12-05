import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orphanSessions } from './orphans';

test('Terminal ohne jede App-Verbindung ist verwaist', () => {
  assert.deepEqual(orphanSessions(['a', 'b', 'c'], [new Set(['a'])]), ['b', 'c']);
});

test('ein anderes Gerät hält es: nicht verwaist', () => {
  assert.deepEqual(orphanSessions(['a', 'b'], [new Set(['a']), new Set(['b'])]), []);
});

test('keine Verbindungen: alle verwaist', () => {
  assert.deepEqual(orphanSessions(['a'], []), ['a']);
});

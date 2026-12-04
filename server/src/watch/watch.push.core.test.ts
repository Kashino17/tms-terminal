import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidePush, SETTLE_MS } from './watch.push.core';

test('decidePush: a prompt the auto-approve takes within a second is never pushed', () => {
  let r = decidePush(undefined, 'a', 0);
  assert.equal(r.push, false);
  r = decidePush(r.memory, null, 900);
  assert.equal(r.push, false);
});

test('decidePush: a prompt that stays open is pushed exactly once', () => {
  let r = decidePush(undefined, 'a', 0);
  r = decidePush(r.memory, 'a', SETTLE_MS - 1);
  assert.equal(r.push, false);
  r = decidePush(r.memory, 'a', SETTLE_MS);
  assert.equal(r.push, true);
  r = decidePush(r.memory, 'a', SETTLE_MS + 5000);
  assert.equal(r.push, false);
});

test('decidePush: a new question after the old one is pushed again', () => {
  let r = decidePush(undefined, 'a', 0);
  r = decidePush(r.memory, 'a', SETTLE_MS);
  r = decidePush(r.memory, 'b', SETTLE_MS + 100);
  assert.equal(r.push, false);
  r = decidePush(r.memory, 'b', 2 * SETTLE_MS + 100);
  assert.equal(r.push, true);
});

test('decidePush: the same question asked again later is pushed again', () => {
  let r = decidePush(undefined, 'a', 0);
  r = decidePush(r.memory, 'a', SETTLE_MS);
  r = decidePush(r.memory, null, SETTLE_MS + 100);
  r = decidePush(r.memory, 'a', SETTLE_MS + 200);
  r = decidePush(r.memory, 'a', 2 * SETTLE_MS + 200);
  assert.equal(r.push, true);
});

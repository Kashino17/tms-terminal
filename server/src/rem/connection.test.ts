import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { isRemRequest, handleRemConnection } from './connection';

test('isRemRequest: nur ?role=rem', () => {
  assert.equal(isRemRequest('/?token=abc&role=rem'), true);
  assert.equal(isRemRequest('/?token=abc&role=dictation'), false);
  assert.equal(isRemRequest('/?token=abc'), false);
  assert.equal(isRemRequest(undefined), false);
});

/** A socket stand-in: messages in, sent JSON out. */
function fakeWs() {
  const ws = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, sent: [] as string[], send(s: string) { this.sent.push(s); } });
  return ws;
}

test('Blasen-Verbindung: Nachrichten gehen an Rem, Antworten zurück, Schließen räumt auf', () => {
  const ws = fakeWs();
  const got: string[] = [];
  let out: ((m: unknown) => void) | null = null;
  handleRemConnection(ws as never, '100.1.2.3', (send) => {
    out = send;
    return { handle: (m) => { got.push(String(m.type)); return true; }, dispose: () => got.push('dispose') };
  }, () => {});
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'rem:open', payload: { background: true } })));
  ws.emit('message', Buffer.from('kein json'));
  out!({ type: 'rem:state', payload: { state: 'listen' } });
  ws.emit('close');
  assert.deepEqual(got, ['rem:open', 'dispose']);
  assert.deepEqual(ws.sent.map((s) => JSON.parse(s).type), ['rem:state']);
});

test('ein Socket-Fehler reißt den Server nicht um (es gibt einen error-Listener)', () => {
  const ws = fakeWs();
  handleRemConnection(ws as never, 'x', () => ({ handle: () => true, dispose: () => {} }), () => {});
  assert.doesNotThrow(() => ws.emit('error', new Error('bad frame')));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemConnection, type SessionLike } from './hub';

function stub() {
  const calls: string[] = [];
  const s: SessionLike = {
    open: (g) => calls.push(`open ${!!g}`), close: () => calls.push('close'), hear: (t) => calls.push(`hear ${t}`),
    stop: () => calls.push('stop'), played: (n) => calls.push(`played ${n}`), confirm: (id, ok) => calls.push(`confirm ${id} ${ok}`),
    dispose: () => calls.push('dispose'), isOpen: true,
  };
  return { s, calls };
}

test('rem:* Nachrichten gehen an die Sitzung, andere nicht', () => {
  const { s, calls } = stub();
  const peers: string[] = [];
  const c = createRemConnection(() => {}, { session: () => s, setPeers: (d, l) => peers.push(`${d}:${l.length}`) });
  assert.equal(c.handle({ type: 'rem:open', payload: { greet: true } }), true);
  c.handle({ type: 'rem:type', payload: { text: 'hallo' } });
  c.handle({ type: 'rem:played', payload: { seq: 3 } });
  c.handle({ type: 'rem:confirm', payload: { id: 'k1', ok: false } });
  c.handle({ type: 'rem:peers', payload: { device: 'Windows', terminals: [{ id: 'w', name: 'T7', device: 'Windows', cli: null, state: 'idle', line: '' }] } });
  c.handle({ type: 'rem:stop' });
  c.handle({ type: 'rem:close' });
  assert.equal(c.handle({ type: 'clipboard:list' }), false);
  assert.deepEqual(calls, ['open true', 'hear hallo', 'played 3', 'confirm k1 false', 'stop', 'close']);
  assert.deepEqual(peers, ['Windows:1']);
});

test('Diktat-Ergebnis mit rem-Kennung erreicht Rem, normales Diktat nicht', () => {
  const { s, calls } = stub();
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {} });
  c.handle({ type: 'rem:open', payload: {} });
  c.dictation({ type: 'dictation:result', payload: { id: 'rem-a1', text: 'Was machen meine Terminals?' } });
  c.dictation({ type: 'dictation:result', payload: { id: 'd-7', text: 'ins Terminal' } });
  assert.deepEqual(calls, ['open false', 'hear Was machen meine Terminals?']);
});

test('Verbindung weg → Sitzung wird aufgeräumt', () => {
  const { s, calls } = stub();
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {} });
  c.handle({ type: 'rem:open', payload: {} });
  c.dispose();
  assert.equal(calls[calls.length - 1], 'dispose');
});

test('Raum auf → die Stimme wird schon geladen (erster Satz ohne Kaltstart)', () => {
  const { s } = stub();
  let warmed = 0;
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, prewarm: () => { warmed++; } });
  c.handle({ type: 'rem:open', payload: {} });
  assert.equal(warmed, 1);
  c.dispose();
});

test('rem:vad: Messwerte des Handy-Mikros landen im Server-Protokoll', () => {
  const { s } = stub();
  const lines: string[] = [];
  const c = createRemConnection(() => {}, { session: () => s, setPeers: () => {}, log: (l) => lines.push(l) });
  assert.equal(c.handle({ type: 'rem:vad', payload: { why: 'pause', ms: 2300, peak: -12, floor: -41, speech: -18 } }), true);
  assert.deepEqual(lines, ['[rem] mic pause after 2300ms — floor -41 dB, voice -18 dB, peak -12 dB']);
});

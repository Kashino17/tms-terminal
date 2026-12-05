/**
 * When the phone's microphone runs for Rem, and how: 'free' (the room listens
 * hands-free, the Mac decides where an utterance ends), 'ptt' (held to talk) or 'off'.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { micPlan } from '../src/season2/rem/micPlan.core.mjs';

const room = { open: true, minimized: false, muted: false, playing: false, server: 'listen', connected: true, holding: false };

test('Raum offen, Rem hört zu → frei', () => {
  assert.equal(micPlan(room), 'free');
  assert.equal(micPlan({ ...room, server: 'sleep' }), 'free', 'LM Studio aus: trotzdem zuhören (wecken)');
});

test('mic plan stays off while playing', () => {
  assert.equal(micPlan({ ...room, playing: true }), 'off', 'ihre eigene Stimme würde sonst zur Äußerung');
  assert.equal(micPlan({ ...room, server: 'speak' }), 'off');
  assert.equal(micPlan({ ...room, server: 'wait' }), 'off');
});

test('Halten gewinnt, auch minimiert, stumm, während sie spricht', () => {
  for (const over of [{}, { minimized: true }, { muted: true }, { playing: true }, { server: 'think' }, { open: false }]) {
    assert.equal(micPlan({ ...room, ...over, holding: true }), 'ptt', JSON.stringify(over));
  }
});

test('Während sie nachdenkt, bleibt das Ohr offen: redet er weiter, gehört es zu seinem Satz', () => {
  assert.equal(micPlan({ ...room, server: 'think' }), 'free');
  assert.equal(micPlan({ ...room, server: 'think', muted: true }), 'off');
  assert.equal(micPlan({ ...room, server: 'think', playing: true }), 'off', 'ihr „Hm“ ohne Echo-Unterdrückung: zu');
});

test('außerhalb des Raums nie frei', () => {
  assert.equal(micPlan({ ...room, minimized: true }), 'off');
  assert.equal(micPlan({ ...room, open: false }), 'off');
});

test('ohne Verbindung nichts, auch nicht gehalten', () => {
  assert.equal(micPlan({ ...room, connected: false }), 'off');
  assert.equal(micPlan({ ...room, connected: false, holding: true }), 'off');
});

test('stumm geschaltet → frei aus', () => {
  assert.equal(micPlan({ ...room, muted: true }), 'off');
});

test('Mit Echo-Unterdrückung bleibt das Ohr offen, während sie spricht (Ins-Wort-fallen)', () => {
  assert.equal(micPlan({ ...room, playing: true, aec: true }), 'free');
  assert.equal(micPlan({ ...room, server: 'speak', aec: true }), 'free');
  assert.equal(micPlan({ ...room, server: 'think', aec: true }), 'free');
  assert.equal(micPlan({ ...room, playing: true, aec: true, muted: true }), 'off');
  assert.equal(micPlan({ ...room, playing: true, aec: true, minimized: true }), 'off');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeechTracker } from './speaking';
import { EchoGate } from './echo';
import { echoOf } from './text';

const speech = (turn: number, seq: number, text: string, ms = 2000) => ({ type: 'rem:speech', payload: { turn, seq, text, audio: 'x', ms, last: false } });

test('SpeechTracker: spricht ab rem:played bis Stückende, mit dem Satz davor', () => {
  let now = 0;
  const t = new SpeechTracker(() => now);
  t.sent(speech(1, 0, 'Game Build ist fertig.'));
  t.sent(speech(1, 1, 'Soll ich die Tests starten?'));
  assert.equal(t.now(), null, 'noch nichts abgespielt');
  t.played(0); now = 1000;
  assert.equal(t.now(), 'Game Build ist fertig.');
  t.played(1); now = 2500;
  assert.equal(t.now(), 'Game Build ist fertig. Soll ich die Tests starten?');
  now = 2500 + 2000 + 500;
  assert.equal(t.now(), null, 'Stück vorbei (+ kurzer Nachhall)');
});

test('SpeechTracker: Stopp oder neuer Zug → still', () => {
  let now = 0;
  const t = new SpeechTracker(() => now);
  t.sent(speech(1, 0, 'Eins.')); t.played(0);
  t.stopped();
  assert.equal(t.now(), null);
  t.sent(speech(2, 0, 'Zwei.')); t.played(0);
  assert.equal(t.now(), 'Zwei.');
  t.sent({ type: 'rem:speech', payload: { turn: 2, seq: 1, text: '', audio: '', ms: 0, last: true } });
  assert.equal(t.now(), 'Zwei.', 'das Schluss-Stück beendet nicht, was noch klingt');
});

test('echoOf: Teil ihres Satzes ist Echo, eigene Worte nicht', () => {
  assert.equal(echoOf('ist fertig soll ich', 'Game Build ist fertig. Soll ich die Tests starten?'), true);
  assert.equal(echoOf('Stopp, warte mal', 'Game Build ist fertig. Soll ich die Tests starten?'), false);
  assert.equal(echoOf('nein lass das', 'Soll ich die Tests starten?'), false);
  assert.equal(echoOf('', 'irgendwas'), false);
});

test('EchoGate: scharf erst nach drei sauberen Antworten, ein Fehlstart setzt zurück', () => {
  const g = new EchoGate();
  const answer = (prob: number, starts = 0) => {
    for (let i = 0; i < 60; i++) g.feed([prob], true);   // ~2 s of her voice
    for (let i = 0; i < starts; i++) g.start();
    return g.feed([0.05], false);
  };
  assert.equal(g.armed, false);
  assert.match(answer(0.05) ?? '', /mean 0\.05.*1\/3/);
  answer(0.08);
  assert.equal(g.armed, false);
  answer(0.1);
  assert.equal(g.armed, true, '3 × sauber');
  answer(0.05, 1);
  assert.equal(g.armed, false, 'Fehlstart → aus');
  answer(0.05); answer(0.05);
  assert.equal(g.armed, false);
  answer(0.05);
  assert.equal(g.armed, true);
  answer(0.4);
  assert.equal(g.armed, false, 'lautes Echo → aus');
});

test('EchoGate: zu kurze Stücke zählen nicht', () => {
  const g = new EchoGate();
  for (let k = 0; k < 3; k++) { for (let i = 0; i < 5; i++) g.feed([0.01], true); g.feed([0.01], false); }
  assert.equal(g.armed, false);
});

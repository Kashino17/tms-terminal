import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer, flowLines, watchScreen, WATCH_ROWS } from './watch.core';
import type { ScreenView } from '../terminal/emulator.mirror';

function scr(rows: string[], cursorY = rows.length - 1): ScreenView {
  return { rows, cursorX: 0, cursorY, cols: 80 };
}

const permission = scr([
  '⏺ Bash(rm -rf build)',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and don\'t ask again for rm commands',
  '   3. No, and tell Claude what to do differently (esc)',
  '',
  ' Esc to cancel',
], 3);

test('watchScreen: drops trailing blank rows and keeps the last WATCH_ROWS', () => {
  const rows = Array.from({ length: 200 }, (_, i) => (i < 150 ? `line ${i}` : ''));
  const w = watchScreen(scr(rows, 149));
  assert.equal(w.rows.length, WATCH_ROWS);
  assert.equal(w.rows[w.rows.length - 1], 'line 149');
  assert.equal(w.prompt, null);
});

test('watchScreen: exposes an open permission prompt with its options', () => {
  const w = watchScreen(permission);
  assert.ok(w.prompt);
  assert.equal(w.prompt!.kind, 'permission');
  assert.equal(w.prompt!.options.length, 3);
  assert.equal(w.prompt!.options[0].text, 'Yes');
});

test('checkAnswer: types the option number when the same prompt is still open', () => {
  const fp = watchScreen(permission).prompt!.fp;
  assert.deepEqual(checkAnswer(permission, fp, 0), { ok: true, keys: '1' });
  assert.deepEqual(checkAnswer(permission, fp, 2), { ok: true, keys: '3' });
});

test('checkAnswer: types nothing when the prompt was already answered elsewhere', () => {
  const fp = watchScreen(permission).prompt!.fp;
  const after = scr(['⏺ Bash(rm -rf build)', '  ⎿ done', '', '> '], 3);
  assert.deepEqual(checkAnswer(after, fp, 0), { ok: false, reason: 'gone' });
});

test('checkAnswer: types nothing when a DIFFERENT prompt is open now', () => {
  const fp = watchScreen(permission).prompt!.fp;
  const other = scr([
    '⏺ Bash(git push --force)',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No, and tell Claude what to do differently (esc)',
    ' Esc to cancel',
  ], 2);
  assert.deepEqual(checkAnswer(other, fp, 0), { ok: false, reason: 'changed' });
});

test('checkAnswer: no screen means nothing is typed', () => {
  assert.deepEqual(checkAnswer(null, 'x', 0), { ok: false, reason: 'gone' });
});

test('checkAnswer: out-of-range option is refused', () => {
  const fp = watchScreen(permission).prompt!.fp;
  assert.deepEqual(checkAnswer(permission, fp, 7), { ok: false, reason: 'bad-option' });
});

test('flowLines: joins Claude-wrapped prose back into one line', () => {
  const rows = [
    '⏺ Comment monitoring stops when the session ends',
    '  or the artifact is republished. Publish the',
    '  Artifact again, or ask Claude to watch it, to',
    '  turn its replies back on.',
    '',
    '❯ ',
  ];
  assert.deepEqual(flowLines(rows, 50), [
    '⏺ Comment monitoring stops when the session ends or the artifact is republished. Publish the Artifact again, or ask Claude to watch it, to turn its replies back on.',
    '',
    '❯',
  ]);
});

test('flowLines: keeps short lines, list items and tool output apart', () => {
  const rows = [
    '⏺ Bash(npm test)',
    '  ⎿  ok 12 tests',
    '  - first point',
    '  - second point',
    'short line',
    '  indented code',
  ];
  assert.deepEqual(flowLines(rows, 50), rows);
});

test('flowLines: glues a link Claude cut at the edge without a space', () => {
  const rows = [
    '  Nach dem Umschalten kommt ein Wächter (https://ana',
    '  lytics.example.com/api/heartbeat); daran denke ich.',
    '  Noch eine Zeile, die ebenfalls bis an den Rand geht',
  ];
  assert.equal(flowLines(rows, 52)[0], '  Nach dem Umschalten kommt ein Wächter (https://analytics.example.com/api/heartbeat); daran denke ich. Noch eine Zeile, die ebenfalls bis an den Rand geht');
});

test('flowLines: never glues the status line onto the input divider', () => {
  const rows = [
    '──────────────────────────────────────────────────',
    '❯ ',
    '──────────────────────────────────────────────────',
    '  ⏵⏵ auto mode on (shift+tab to cycle) · ← 1 ag…',
  ];
  assert.equal(flowLines(rows, 50).length, 4);
});

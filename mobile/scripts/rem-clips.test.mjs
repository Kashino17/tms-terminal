/**
 * Rems Reaktions-Clips („Oh – sorry, sag du.“, „mhm“, Lachen) liegen fertig auf dem Handy.
 * Beim Öffnen schickt der Mac die Liste: Neue werden geladen, bekannte bleiben, entfernte freigegeben.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planClips, clipFileName } from '../src/season2/rem/clipCache.core.mjs';

test('planClips: neue laden, bekannte behalten, entfernte freigeben', () => {
  const plan = planClips(['a', 'b', 'c'], [{ id: 'b' }, { id: 'c' }, { id: 'd' }]);
  assert.deepEqual(plan, { load: ['d'], release: ['a'] });
});

test('planClips: leerer Speicher lädt alles; doppelte Ids nur einmal', () => {
  assert.deepEqual(planClips([], [{ id: 'x' }, { id: 'x' }, { id: 'y' }]), { load: ['x', 'y'], release: [] });
});

test('clipFileName: nur sichere Zeichen im Dateinamen', () => {
  assert.equal(clipFileName('sorry-1'), 'rem-clip-sorry-1.wav');
  assert.equal(clipFileName('../böse/name'), 'rem-clip-___b_se_name.wav');
});

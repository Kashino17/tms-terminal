/** Pure decision for watch pushes (tested in watch.push.core.test.ts). */

/** A prompt must stay open this long — auto-approve usually answers within a second. */
export const SETTLE_MS = 2000;

export interface PushMemory {
  /** Fingerprint currently on screen, and since when. */
  fp: string | null;
  since: number;
  /** Fingerprint we already pushed (one push per question). */
  pushed: string | null;
}

export function decidePush(prev: PushMemory | undefined, fp: string | null, now: number): { memory: PushMemory; push: boolean } {
  const m: PushMemory = prev ? { ...prev } : { fp: null, since: now, pushed: null };
  if (fp !== m.fp) { m.fp = fp; m.since = now; }
  if (!fp) { m.pushed = null; return { memory: m, push: false }; }
  if (m.pushed === fp || now - m.since < SETTLE_MS) return { memory: m, push: false };
  m.pushed = fp;
  return { memory: m, push: true };
}

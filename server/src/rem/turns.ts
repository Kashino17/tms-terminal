/**
 * When the user starts and stops talking, from Silero's speech probabilities —
 * the rule OpenAI's server VAD uses (threshold, prefix padding, silence duration),
 * plus a longer wait while the live text sounds unfinished ("…, und", "ähm").
 * Pure: the listener feeds it frames and acts on the events.
 */

export type TurnEvent =
  | { type: 'start'; fromMs: number }
  | { type: 'end'; atMs: number; by: 'pause' | 'cap' | 'ptt' };

export interface TurnOptions {
  /** Speech starts at this probability … */
  startProb: number;
  /** … held this long. */
  startMs: number;
  /** Below this a frame counts as silence (between both: still speaking). */
  endProb: number;
  /** Silence that ends an utterance … */
  endMs: number;
  /** … or this much while the live text sounds unfinished. */
  unfinishedMs: number;
  capMs: number;
  /** Audio kept before the detected start (the first syllable is quiet). */
  padMs: number;
}

const DEFAULTS: TurnOptions = { startProb: 0.5, startMs: 200, endProb: 0.35, endMs: 600, unfinishedMs: 1500, capMs: 60_000, padMs: 300 };
/** Silero rates 512 samples at 16 kHz. */
const FRAME_MS = 32;

export function createTurns(o: Partial<TurnOptions> = {}) {
  const opt = { ...DEFAULTS, ...o };
  const startFrames = Math.ceil(opt.startMs / FRAME_MS);
  let speaking = false;
  let run = 0;
  let runStartMs = 0;
  let speechStartMs = 0;
  let silent = 0;
  let text = '';

  const close = (atMs: number, by: 'pause' | 'cap' | 'ptt'): TurnEvent => {
    speaking = false; run = 0; silent = 0; text = '';
    return { type: 'end', atMs, by };
  };

  return {
    /** Probabilities of consecutive frames; `atMs` is where the first one starts. */
    feed(probs: number[], atMs: number): TurnEvent[] {
      const evs: TurnEvent[] = [];
      probs.forEach((p, i) => {
        const t = atMs + i * FRAME_MS;
        if (!speaking) {
          if (p >= opt.startProb) {
            if (run === 0) runStartMs = t;
            if (++run >= startFrames) {
              speaking = true; silent = 0; speechStartMs = runStartMs;
              evs.push({ type: 'start', fromMs: Math.max(0, runStartMs - opt.padMs) });
            }
          } else run = 0;
          return;
        }
        silent = p < opt.endProb ? silent + 1 : 0;
        const wait = isUnfinished(text) ? opt.unfinishedMs : opt.endMs;
        if (silent * FRAME_MS >= wait) evs.push(close(t + FRAME_MS, 'pause'));
        else if (t + FRAME_MS - speechStartMs >= opt.capMs) evs.push(close(t + FRAME_MS, 'cap'));
      });
      return evs;
    },
    /** The live text so far: an unfinished sentence waits longer. */
    setText(t: string): void { text = t; },
    /** Hold released: ends now — if anything was said at all. */
    endNow(atMs: number): TurnEvent[] { return speaking ? [close(atMs, 'ptt')] : []; },
    reset(): void { speaking = false; run = 0; silent = 0; text = ''; },
    get speaking(): boolean { return speaking; },
  };
}

/** Words a sentence does not end on, even with a period after them. */
const DANGLING = new Set(['und', 'aber', 'oder', 'weil', 'dass', 'wenn', 'denn', 'sondern', 'bzw', 'äh', 'ähm', 'öhm', 'hm']);

/** The live text trails off: no closing punctuation, an ellipsis, or a dangling "und"/"ähm". */
export function isUnfinished(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/(\.\.\.|…)["“”»)]*$/.test(t)) return true;
  if (!/[.?!]["“”»)]*$/.test(t)) return true;
  const last = t.toLowerCase().replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/).pop() ?? '';
  return DANGLING.has(last);
}

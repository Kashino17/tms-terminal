/**
 * What the phone is playing of Rem's voice right now — for her ears, so her own
 * voice coming back through the microphone is recognised as echo. Fed with the
 * session's outgoing rem:speech and the phone's rem:played.
 */
const TAIL_MS = 400;   // room echo after a piece ends

interface Piece { text: string; ms: number }

export class SpeechTracker {
  private turn = -1;
  private pieces = new Map<number, Piece>();
  private current: { seq: number; until: number } | null = null;

  constructor(private nowMs: () => number = Date.now) {}

  sent(m: { type: string; payload?: unknown }): void {
    if (m.type !== 'rem:speech') return;
    const p = (m.payload ?? {}) as { turn?: number; seq?: number; text?: string; ms?: number; audio?: string };
    if (typeof p.turn !== 'number' || typeof p.seq !== 'number') return;
    if (p.turn !== this.turn) { this.turn = p.turn; this.pieces.clear(); this.current = null; }
    if (p.audio && p.text) this.pieces.set(p.seq, { text: p.text, ms: typeof p.ms === 'number' ? p.ms : 0 });
  }

  played(seq: number): void {
    const p = this.pieces.get(seq);
    if (p) this.current = { seq, until: this.nowMs() + p.ms + TAIL_MS };
  }

  stopped(): void { this.current = null; }

  /** The playing piece (with the one before — live text may span both), or null when she is quiet. */
  now(): string | null {
    const c = this.current;
    if (!c || this.nowMs() > c.until) return null;
    const prev = this.pieces.get(c.seq - 1)?.text;
    const cur = this.pieces.get(c.seq)?.text ?? '';
    return prev ? `${prev} ${cur}` : cur;
  }
}

/**
 * What the phone is playing of Rem's voice right now — for her ears, so her own
 * voice coming back through the microphone is recognised as echo. Fed with the
 * session's outgoing rem:speech and the phone's rem:played.
 */
const TAIL_MS = 400;   // room echo after a piece ends
/** Her words may still come back this long after a piece ended: audio is rated ~0.4–1 s after it was recorded. */
const RECENT_MS = 2500;

interface Piece { text: string; ms: number }

export class SpeechTracker {
  private turn = -1;
  private pieces = new Map<number, Piece>();
  private current: { seq: number; until: number } | null = null;
  /** The last piece that played and when it ended (or was stopped). */
  private last: { text: string; end: number } | null = null;

  constructor(private nowMs: () => number = Date.now) {}

  /** What plays now is only a reaction clip ("mhm", "Oh – sorry"), not her answer. */
  clipOnly(): boolean {
    return this.now() !== null && this.current?.seq === -1;
  }

  sent(m: { type: string; payload?: unknown }): void {
    if (m.type === 'rem:clip') {
      // A reaction clip plays at once (or right after the piece): her voice for its length.
      const c = (m.payload ?? {}) as { text?: string; ms?: number; after?: boolean };
      // "After the piece" plays later, at a time only the phone knows: the piece playing stays hers.
      if (!c.text || c.after) return;
      const now = this.nowMs(), ms = typeof c.ms === 'number' ? c.ms : 0;
      this.current = { seq: -1, until: now + ms + TAIL_MS };
      this.pieces.set(-1, { text: c.text, ms });
      this.last = { text: c.text, end: now + ms };
      return;
    }
    if (m.type !== 'rem:speech') return;
    const p = (m.payload ?? {}) as { turn?: number; seq?: number; text?: string; ms?: number; audio?: string };
    if (typeof p.turn !== 'number' || typeof p.seq !== 'number') return;
    if (p.turn !== this.turn) { this.turn = p.turn; this.pieces.clear(); this.current = null; }
    if (p.audio && p.text) this.pieces.set(p.seq, { text: p.text, ms: typeof p.ms === 'number' ? p.ms : 0 });
  }

  played(seq: number): void {
    const p = this.pieces.get(seq);
    if (!p) return;
    const now = this.nowMs();
    this.current = { seq, until: now + p.ms + TAIL_MS };
    const prev = this.pieces.get(seq - 1)?.text;
    this.last = { text: prev ? `${prev} ${p.text}` : p.text, end: now + p.ms };
  }

  stopped(): void {
    this.current = null;
    if (this.last) this.last.end = Math.min(this.last.end, this.nowMs());
  }

  /** Her words of the last ~2.5 s (also while she still speaks): what an echo could still be. */
  recent(): string | null {
    const l = this.last;
    return l && this.nowMs() <= l.end + RECENT_MS ? l.text : null;
  }

  /** The playing piece (with the one before — live text may span both), or null when she is quiet. */
  now(): string | null {
    const c = this.current;
    if (!c || this.nowMs() > c.until) return null;
    const prev = this.pieces.get(c.seq - 1)?.text;
    const cur = this.pieces.get(c.seq)?.text ?? '';
    return prev ? `${prev} ${cur}` : cur;
  }
}

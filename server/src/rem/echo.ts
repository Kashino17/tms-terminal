/**
 * The echo gate (spec: interrupting only after measuring the echo on the device).
 * While Rem speaks, the microphone hears her through the speaker unless the phone
 * cancels it. Per answer the speech detector's mean probability and false starts
 * are measured; interrupting is armed only after the last 3 answers were clean.
 */
const NEED = 3;
const MAX_MEAN = 0.2;
/** Frames (32 ms) of her voice an answer needs to count: ~1 s. */
const MIN_FRAMES = 30;

export class EchoGate {
  private sum = 0;
  private frames = 0;
  private echoed = false;
  private void_ = false;
  private was = false;
  private clean = 0;

  get armed(): boolean { return this.clean >= NEED; }

  /** Rated frames; `speaking` = her voice is playing. Returns a log line when an answer ends. */
  feed(probs: number[], speaking: boolean): string | null {
    let line: string | null = null;
    if (!speaking && this.was) line = this.close();
    this.was = speaking;
    if (speaking) for (const p of probs) { this.sum += p; this.frames++; }
    return line;
  }

  /** Her own voice came back as an utterance: proof of echo, interrupting off. */
  echo(): void { this.echoed = true; this.clean = 0; }

  /** He really talked over her: this answer measures him, not her echo — it does not count. */
  skip(): void { this.void_ = true; }

  private close(): string | null {
    const frames = this.frames, echoed = this.echoed, skipped = this.void_;
    const mean = frames ? this.sum / frames : 0;
    this.sum = 0; this.frames = 0; this.echoed = false; this.void_ = false;
    if (skipped && !echoed) return `[rem] echo probe: skipped (he spoke over her) (${this.clean}/${NEED}${this.armed ? ', interrupting armed' : ''})`;
    if (frames < MIN_FRAMES) return null;
    const ok = mean < MAX_MEAN && !echoed;
    this.clean = ok ? Math.min(NEED, this.clean + 1) : 0;
    return `[rem] echo probe: mean ${mean.toFixed(2)}, ${echoed ? 'echo heard' : 'no echo heard'}, ${(frames * 0.032).toFixed(1)}s → ${ok ? 'clean' : 'echo'} (${this.clean}/${NEED}${this.armed ? ', interrupting armed' : ''})`;
  }
}

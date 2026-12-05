/**
 * Rem's "Lagebild": what happened in each terminal lately, in 1–2 sentences, kept
 * fresh in the background while a room is open. Field 05.12.: she knew only name,
 * state and task title — the content took a tool round, which the model made in
 * 21 of 82 turns; otherwise she guessed. With the brief in front of every sentence,
 * "what's the state at …?" is answered at once, and a misheard name is found by
 * what was done there.
 *
 * A terminal is summarised when its screen has been quiet for SETTLE_MS (a step is
 * done), or — while it keeps working — at most every REFRESH_MS. One at a time.
 */
export const SETTLE_MS = 3000;
export const REFRESH_MS = 60_000;

export interface BriefDeps {
  /** Local terminals now. */
  sessions(): string[];
  /** Changes with every new output (null: unknown → never summarised). */
  version(id: string): number | null;
  name(id: string): string;
  /** What to summarise: the CLI's own log and the screen's end. */
  source(id: string): Promise<string>;
  summarize(name: string, text: string, signal: AbortSignal): Promise<string>;
  now(): number;
  log(line: string): void;
}

interface Known { v: number; text: string; at: number }

export class TerminalBriefs {
  private known = new Map<string, Known>();
  private seen = new Map<string, { v: number; at: number }>();
  private running: AbortController | null = null;

  constructor(private deps: BriefDeps) {}

  get(id: string): string | null { return this.known.get(id)?.text || null; }

  /** Called on every screen poll: picks one terminal that needs a fresh brief. */
  tick(): void {
    const now = this.deps.now();
    const ids = this.deps.sessions();
    const alive = new Set(ids);
    for (const id of [...this.seen.keys()]) if (!alive.has(id)) { this.seen.delete(id); this.known.delete(id); }
    if (this.running) return;
    let pick: { id: string; v: number } | null = null;
    for (const id of ids) {
      const v = this.deps.version(id);
      if (v === null) continue;
      const s = this.seen.get(id);
      if (!s || s.v !== v) this.seen.set(id, { v, at: now });
      const k = this.known.get(id);
      if (k?.v === v) continue;
      const quiet = now - (this.seen.get(id)?.at ?? now) >= SETTLE_MS;
      const stale = !k || now - k.at >= REFRESH_MS;
      // New terminal: once it is quiet. Known: quiet again, or busy for a minute since the last brief.
      if (!pick && (k ? quiet || stale : quiet)) pick = { id, v };
    }
    if (pick) void this.run(pick.id, pick.v);
  }

  /** The room closed: nothing runs in the background (energy). */
  stop(): void { this.running?.abort(); this.running = null; }

  private async run(id: string, v: number): Promise<void> {
    const ctl = new AbortController();
    this.running = ctl;
    const t0 = this.deps.now();
    const name = this.deps.name(id);
    try {
      const text = (await this.deps.source(id)).trim();
      if (ctl.signal.aborted) return;
      const brief = text ? clean(await this.deps.summarize(name, text.slice(-6000), ctl.signal)) : '';
      if (ctl.signal.aborted) return;
      this.known.set(id, { v, text: brief, at: this.deps.now() });
      this.deps.log(`[rem] brief ${name}: ${brief.length} chars, ${this.deps.now() - t0} ms`);
    } catch (e) {
      // Not again for this version: a failing model must not be asked every 1.5 s.
      if (!ctl.signal.aborted) {
        const old = this.known.get(id);
        this.known.set(id, { v, text: old?.text ?? '', at: this.deps.now() });
        this.deps.log(`[rem] brief ${name} failed: ${(e as Error)?.message ?? e}`);
      }
    } finally {
      if (this.running === ctl) this.running = null;
    }
  }
}

/** One line, no markdown, at most ~300 characters. */
function clean(s: string): string {
  const one = s.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
  return one.length > 300 ? one.slice(0, 297).replace(/\s+\S*$/, '') + ' …' : one;
}

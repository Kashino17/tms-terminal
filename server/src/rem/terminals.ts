/**
 * What Rem knows about every terminal: name, device, which AI is in it and
 * whether it works, is done, waits for an approval or asks a question.
 * Mac terminals come from the server itself; other devices' terminals are
 * handed in by the app (it is the one connected to all of them).
 */
import type { Activity } from '../terminal/activity';
import type { PromptClass } from '../notifications/prompt.classifier';

export type RemTermState = 'working' | 'done' | 'waiting' | 'asking' | 'idle';
export interface RemTerminal {
  id: string;
  name: string;
  device: string;
  cli: string | null;
  state: RemTermState;
  line: string;
  prompt?: { kind: string; question: string; options: string[] };
}

export interface BoardSources {
  sessions(): Array<{ id: string; processName?: string }>;
  title(id: string): string | null;
  device: string;
}

const CLIS = ['claude', 'codex', 'gemini', 'opencode'];

export class TerminalBoard {
  private prompts = new Map<string, PromptClass>();
  private activities = new Map<string, Activity>();
  private peers = new Map<string, RemTerminal[]>();
  private listeners = new Set<(t: RemTerminal, prev: RemTermState) => void>();

  constructor(private src: BoardSources) {}

  /** This server's own device name; everything else is a peer. */
  get device(): string { return this.src.device; }

  notePrompt(sid: string, cls: PromptClass | null): void {
    this.changing(sid, () => { if (cls && cls.kind !== 'none') this.prompts.set(sid, cls); else this.prompts.delete(sid); });
  }

  noteActivity(sid: string, a: Activity | null): void {
    this.changing(sid, () => { if (a) this.activities.set(sid, a); else this.activities.delete(sid); });
  }

  setPeers(device: string, list: RemTerminal[]): void {
    const before = new Map((this.peers.get(device) ?? []).map((t) => [t.id, t.state]));
    const next = list.map((t) => ({ ...t, device }));
    this.peers.set(device, next);
    for (const t of next) {
      const prev = before.get(t.id) ?? 'idle';
      if (prev !== t.state) this.emit(t, prev);
    }
  }

  list(): RemTerminal[] {
    const local = this.src.sessions().map((s) => this.local(s));
    return [...local, ...[...this.peers.values()].flat()];
  }

  /**
   * The terminal the user means. Names come through speech recognition, so
   * they arrive misheard ("Improved LP", "Improve, LP" for "Improve LP"):
   * exact id, else the same letters ignoring case/spaces/punctuation, else a
   * part of exactly one name, else the one clearly closest name. Two equally
   * good candidates: null (ask instead of guessing).
   */
  find(nameOrId: string): RemTerminal | null {
    const all = this.list();
    const q = normName(nameOrId);
    if (!q) return null;
    const byId = all.find((t) => t.id === nameOrId.trim());
    if (byId) return byId;
    const exact = all.filter((t) => normName(t.name) === q);
    if (exact.length === 1) return exact[0];
    const part = all.filter((t) => { const n = normName(t.name); return n.includes(q) || (n.length >= 3 && q.includes(n)); });
    if (part.length === 1) return part[0];
    if (part.length > 1) return null;
    const ranked = all.map((t) => ({ t, s: likeness(q, normName(t.name)) })).sort((a, b) => b.s - a.s);
    if (ranked[0] && ranked[0].s >= 0.72 && ranked[0].s - (ranked[1]?.s ?? 0) >= 0.08) return ranked[0].t;
    return null;
  }

  /** Up to three names that might be meant (for asking back), most alike first. */
  closest(nameOrId: string): RemTerminal[] {
    const q = normName(nameOrId);
    if (!q) return [];
    return this.list()
      .map((t) => { const n = normName(t.name); return { t, s: n.includes(q) || (n.length >= 3 && q.includes(n)) ? 0.6 + 0.4 * Math.min(n.length, q.length) / Math.max(n.length, q.length) : likeness(q, n) }; })
      .filter((x) => x.s >= 0.45)
      .sort((a, b) => b.s - a.s)
      .slice(0, 3)
      .map((x) => x.t);
  }

  onChange(fn: (t: RemTerminal, prev: RemTermState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private local(s: { id: string; processName?: string }): RemTerminal {
    const cls = this.prompts.get(s.id);
    const act = this.activities.get(s.id);
    const proc = (s.processName ?? '').toLowerCase();
    const t: RemTerminal = {
      id: s.id,
      name: this.src.title(s.id) || act?.task || s.processName || 'Terminal',
      device: this.src.device,
      cli: CLIS.find((c) => proc.includes(c)) ?? null,
      state: cls ? (cls.kind === 'question' ? 'asking' : 'waiting') : act ? act.state : 'idle',
      line: act?.task ?? '',
    };
    if (cls) t.prompt = { kind: cls.kind, question: cls.question, options: cls.options.map((o) => o.text) };
    return t;
  }

  private changing(sid: string, mutate: () => void): void {
    const known = this.src.sessions().find((s) => s.id === sid) ?? { id: sid };
    const prev = this.local(known).state;
    mutate();
    const now = this.local(known);
    if (now.state !== prev) this.emit(now, prev);
  }

  private emit(t: RemTerminal, prev: RemTermState): void {
    for (const fn of this.listeners) { try { fn(t, prev); } catch { /* a listener must not break the board */ } }
  }
}

/** Letters and digits only, lower case, accents folded: "Improve, LP" → "improvelp". */
export function normName(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 1 = same, 0 = nothing alike (edit distance relative to the longer name). */
export function likeness(a: string, b: string): number {
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

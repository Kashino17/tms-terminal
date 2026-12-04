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

  /** Exact id, else name ignoring case, else a part of exactly one name. */
  find(nameOrId: string): RemTerminal | null {
    const all = this.list();
    const q = nameOrId.trim().toLowerCase();
    if (!q) return null;
    const byId = all.find((t) => t.id === nameOrId);
    if (byId) return byId;
    const exact = all.filter((t) => t.name.toLowerCase() === q);
    if (exact.length === 1) return exact[0];
    const part = all.filter((t) => t.name.toLowerCase().includes(q));
    return part.length === 1 ? part[0] : null;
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

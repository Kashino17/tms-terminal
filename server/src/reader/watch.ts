/**
 * Keeps an eye on every terminal: which AI tool runs in it (the app shows the
 * book button for it) and, while one does, snapshots of its project folder —
 * every few seconds and right when a prompt is sent — so each round's changes
 * can be shown later.
 */
import { listProcessesWithArgs, detectCli } from './cli';
import { readProcessCwd } from '../terminal/cwd.utils';
import { snapshots } from './snapshots';
import type { CliKind } from './types';

export interface WatchedSession { id: string; pid: number; cwd?: string }
interface Entry { kind: CliKind; pid: number; root?: string; rootFor?: number }

const TICK_MS = process.platform === 'win32' ? 40_000 : 15_000;
const SNAP_GAP_MS = process.platform === 'win32' ? 30_000 : 12_000;

export class ReaderWatch {
  private entries = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private listeners = new Set<(changed: Record<string, CliKind | null>) => void>();

  constructor(private readonly sessions: () => WatchedSession[]) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref?.();
    setTimeout(() => { void this.tick(); }, 3000).unref?.();
  }

  onChange(fn: (changed: Record<string, CliKind | null>) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** sessionId → AI tool, for every terminal that runs one. */
  all(): Record<string, CliKind> {
    const out: Record<string, CliKind> = {};
    for (const [id, e] of this.entries) out[id] = e.kind;
    return out;
  }

  rootOf(sessionId: string): string | undefined { return this.entries.get(sessionId)?.root; }

  /** The reader found the folder in the CLI's own log (Windows has no process cwd). */
  setRoot(sessionId: string, root: string): void { const e = this.entries.get(sessionId); if (e) e.root = root; }

  /** A prompt was sent: snapshot now, before the AI starts changing files. */
  onInput(sessionId: string, data: string): void {
    if (!data.includes('\r') && !data.includes('\n')) return;
    const e = this.entries.get(sessionId);
    if (e?.root) void snapshots.snapshot(e.root);
  }

  forget(sessionId: string): void {
    if (this.entries.delete(sessionId)) this.emit({ [sessionId]: null });
  }

  private emit(changed: Record<string, CliKind | null>): void {
    if (!Object.keys(changed).length) return;
    for (const fn of this.listeners) { try { fn(changed); } catch { /* listener gone */ } }
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const list = this.sessions();
      const procs = await listProcessesWithArgs();
      if (!procs.length) return;
      const changed: Record<string, CliKind | null> = {};
      const live = new Set(list.map((s) => s.id));
      for (const id of [...this.entries.keys()]) if (!live.has(id)) { this.entries.delete(id); changed[id] = null; }
      for (const s of list) {
        const det = detectCli(procs, s.pid);
        const prev = this.entries.get(s.id);
        if (!det) { if (prev) { this.entries.delete(s.id); changed[s.id] = null; } continue; }
        const e: Entry = prev && prev.pid === det.pid ? prev : { kind: det.kind, pid: det.pid, root: prev?.root };
        if (!prev || prev.kind !== det.kind) changed[s.id] = det.kind;
        this.entries.set(s.id, e);
        if (e.rootFor !== det.pid) {
          const dir = (await readProcessCwd(det.pid)) || s.cwd;
          if (dir) { e.root = await snapshots.projectRoot(dir); e.rootFor = det.pid; }
        }
        if (e.root) void snapshots.snapshot(e.root, SNAP_GAP_MS);
      }
      this.emit(changed);
    } catch { /* next tick */ } finally { this.busy = false; }
  }
}

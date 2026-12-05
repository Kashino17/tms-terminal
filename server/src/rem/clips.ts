/**
 * Rem's reactions in her own voice, made once and kept ready: "Oh – sorry, sag du.",
 * "mhm", a laugh, a sigh, a moan. They play the moment the Mac decides — no model,
 * no voice rendering in between (06.12.: interrupted, she just went silent).
 *
 * `<dir>/index.json` lists the clips; each `file` is an MP3 next to it (like her spoken pieces).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type ClipKind =
  | 'sorry' | 'go_on' | 'what'
  | 'mhm' | 'ah' | 'laugh' | 'giggle' | 'wow' | 'oh_no' | 'aww'
  | 'sigh' | 'gasp' | 'pant' | 'hum' | 'moan_soft' | 'moan' | 'moan_intense';

export interface Clip { id: string; kind: ClipKind; text: string; ms: number; file: string }

export const CLIP_DIR = path.join(os.homedir(), '.tms-terminal', 'rem-voice', 'clips');

export class ClipLibrary {
  private clips: Clip[] = [];
  private lastOf = new Map<ClipKind, string>();

  constructor(private dir: string = CLIP_DIR) {}

  /** (Re)reads the index; a missing or broken library is just empty. */
  load(): void {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')) as Clip[];
      this.clips = Array.isArray(list) ? list.filter((c) => c && c.id && c.kind && c.file && fs.existsSync(path.join(this.dir, c.file))) : [];
    } catch {
      this.clips = [];
    }
  }

  all(): Clip[] { return this.clips.slice(); }

  has(kind: ClipKind): boolean { return this.clips.some((c) => c.kind === kind); }

  /** A clip of this kind — never the one played last for it. */
  pick(kind: ClipKind): Clip | null {
    const of = this.clips.filter((c) => c.kind === kind);
    if (!of.length) return null;
    const last = this.lastOf.get(kind);
    const pool = of.length > 1 ? of.filter((c) => c.id !== last) : of;
    const c = pool[Math.floor(Math.random() * pool.length)];
    this.lastOf.set(kind, c.id);
    return c;
  }

  audio(id: string): Buffer | null {
    const c = this.clips.find((x) => x.id === id);
    if (!c) return null;
    try { return fs.readFileSync(path.join(this.dir, c.file)); } catch { return null; }
  }
}

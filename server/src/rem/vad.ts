/**
 * Silero VAD for Rem's listening: a small Python sidecar of its own (never the
 * Whisper process — dictation stays untouched) that rates every 32 ms of audio
 * as speech or not. A neural detector, because the phone's loudness rule could
 * not tell the user from a loud room or people talking nearby (field test 05.12.).
 */
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { SIDECAR_DIR, VENV_PYTHON } from '../audio/whisper-sidecar';

/** Samples per rating: 32 ms at 16 kHz (Silero's frame). */
export const VAD_FRAME = 512;
const SCRIPT = path.join(SIDECAR_DIR, 'rem_vad_sidecar.py');
/** The first call also waits for torch to load (~1–2 s). */
const CALL_TIMEOUT_MS = 10_000;
/** After this many crashes the detector stays off; listening falls back to loudness. */
const MAX_FAILURES = 3;

/** silero-vad is installed in the dictation venv (macOS). */
export function vadAvailable(python: string = VENV_PYTHON): boolean {
  if (!fs.existsSync(python) || !fs.existsSync(SCRIPT)) return false;
  const lib = path.join(path.dirname(python), '..', 'lib');
  try { return fs.readdirSync(lib).some((d) => fs.existsSync(path.join(lib, d, 'site-packages', 'silero_vad'))); } catch { return false; }
}

interface Pending { resolve: (p: number[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

export class VadSidecar {
  private child: ChildProcess | null = null;
  private out = '';
  private seq = 0;
  private pending = new Map<number, Pending>();
  private failures = 0;
  private disposed = false;

  constructor(private opts: { python?: string; script?: string; log?: (m: string) => void } = {}) {}

  /** One speech probability per full frame; the remainder waits for this stream's next call. */
  probs(stream: string, pcm: Float32Array): Promise<number[]> {
    if (this.disposed || this.failures >= MAX_FAILURES) return Promise.reject(new Error('vad down'));
    const child = this.ensure();
    const id = ++this.seq;
    const i16 = Buffer.alloc(pcm.length * 2);
    for (let i = 0; i < pcm.length; i++) i16.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767))), i * 2);
    return new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('vad down: no answer')); }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin?.write(JSON.stringify({ id, stream, pcm: i16.toString('base64') }) + '\n');
    });
  }

  /** Forget a stream's state and remainder (a new utterance, a closed connection). */
  reset(stream: string): void {
    this.child?.stdin?.write(JSON.stringify({ op: 'reset', stream }) + '\n');
  }

  dispose(): void {
    this.disposed = true;
    const c = this.child; this.child = null;
    c?.kill();
    this.failAll('vad down: closed');
  }

  private ensure(): ChildProcess {
    if (this.child) return this.child;
    const child = spawn(this.opts.python ?? VENV_PYTHON, ['-I', this.opts.script ?? SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.out = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      this.out += chunk.toString();
      let nl: number;
      while ((nl = this.out.indexOf('\n')) >= 0) {
        const line = this.out.slice(0, nl); this.out = this.out.slice(nl + 1);
        let r: { id?: number; probs?: number[]; error?: string };
        try { r = JSON.parse(line); } catch { continue; }
        const p = r.id != null ? this.pending.get(r.id) : undefined;
        if (!p) continue;
        this.pending.delete(r.id!); clearTimeout(p.timer);
        if (r.error) p.reject(new Error(`vad: ${r.error}`)); else p.resolve(r.probs ?? []);
      }
    });
    let lastErr = '';
    child.stderr?.on('data', (b: Buffer) => { lastErr = b.toString().trim().split('\n').pop() ?? lastErr; });
    child.stdin?.on('error', () => { /* EPIPE when the process is gone — 'exit'/'error' report it */ });
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.child = null;
      this.failures++;
      this.opts.log?.(`[rem] vad sidecar stopped (${why}${lastErr ? `: ${lastErr}` : ''})`);
      this.failAll(`vad down: ${why}`);
    };
    child.on('error', (e) => gone(e.message));
    child.on('exit', (code) => gone(`exit ${code}`));
    return child;
  }

  private failAll(why: string): void {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(why)); this.pending.delete(id); }
  }
}

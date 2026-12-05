/**
 * His voice for Rem's ears (rem_voiceid_sidecar.py): a score per utterance of how
 * much it sounds like him. Field 05.12.: colleagues, TV and her own echo became
 * "his" sentences; text alone could not tell. Measured on his captures: him ≥ 0.45
 * (median 0.73), her voice ≤ 0.40, other voices ≈ −0.15.
 */
import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SIDECAR_DIR, VENV_PYTHON } from '../audio/whisper-sidecar';

const SCRIPT = path.join(SIDECAR_DIR, 'rem_voiceid_sidecar.py');
const MODEL = path.join(os.homedir(), '.tms-terminal', 'models', 'wespeaker_en_voxceleb_resnet34_LM.onnx');
/** The first call waits for the model and, once ever, for his profile from the captures (~10 s). */
const CALL_TIMEOUT_MS = 20_000;
const MAX_FAILURES = 3;

/** Below: not him — not answered. */
export const NOT_HIM = 0.35;
/** At least: him — may talk over her, and the profile learns from it (learn: clearly him). */
export const HIM = 0.45;
export const LEARN = 0.6;
/** Shorter speech gives no reliable print: never judged. */
export const MIN_VOICE_SECS = 0.8;

export function voiceIdAvailable(python: string = VENV_PYTHON): boolean {
  if (!fs.existsSync(python) || !fs.existsSync(SCRIPT) || !fs.existsSync(MODEL)) return false;
  const lib = path.join(path.dirname(python), '..', 'lib');
  try { return fs.readdirSync(lib).some((d) => fs.existsSync(path.join(lib, d, 'site-packages', 'sherpa_onnx'))); } catch { return false; }
}

export interface VoiceId {
  /** null: no profile yet, too short, or the sidecar is down — then nothing is judged. */
  score(pcm: Float32Array): Promise<number | null>;
  learn(pcm: Float32Array): void;
}

interface Pending { resolve: (r: { score?: number | null }) => void; timer: NodeJS.Timeout }

export class VoiceIdSidecar implements VoiceId {
  private child: ChildProcess | null = null;
  private out = '';
  private seq = 0;
  private pending = new Map<number, Pending>();
  private failures = 0;

  constructor(private opts: { python?: string; script?: string; log?: (m: string) => void } = {}) {}

  async score(pcm: Float32Array): Promise<number | null> {
    const r = await this.call('score', pcm);
    return typeof r.score === 'number' ? r.score : null;
  }

  learn(pcm: Float32Array): void { void this.call('learn', pcm); }

  dispose(): void {
    const c = this.child; this.child = null;
    c?.kill();
    this.failAll();
  }

  private call(op: string, pcm: Float32Array): Promise<{ score?: number | null }> {
    if (this.failures >= MAX_FAILURES) return Promise.resolve({});
    const child = this.ensure();
    const id = ++this.seq;
    const i16 = Buffer.alloc(pcm.length * 2);
    for (let i = 0; i < pcm.length; i++) i16.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767))), i * 2);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({}); }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      child.stdin?.write(JSON.stringify({ id, op, pcm: i16.toString('base64') }) + '\n');
    });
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
        let r: { id?: number; score?: number | null; error?: string };
        try { r = JSON.parse(line); } catch { continue; }
        const p = r.id != null ? this.pending.get(r.id) : undefined;
        if (!p) continue;
        this.pending.delete(r.id!); clearTimeout(p.timer);
        if (r.error) this.opts.log?.(`[rem] voice id: ${r.error}`);
        p.resolve(r);
      }
    });
    let lastErr = '';
    child.stderr?.on('data', (b: Buffer) => { lastErr = b.toString().trim().split('\n').pop() ?? lastErr; });
    child.stdin?.on('error', () => { /* EPIPE: 'exit' reports it */ });
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.child = null;
      this.failures++;
      this.opts.log?.(`[rem] voice id sidecar stopped (${why}${lastErr ? `: ${lastErr}` : ''})`);
      this.failAll();
    };
    child.on('error', (e) => gone(e.message));
    child.on('exit', (code) => gone(`exit ${code}`));
    return child;
  }

  /** A failure never blocks listening: unanswered calls resolve to "unknown". */
  private failAll(): void {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({}); this.pending.delete(id); }
  }
}

/**
 * Test bench for Rem's ears: real Fold recordings (local captures, never in git —
 * the user's voice and bystanders) go through the real chain — AAC upload like the
 * phone, AdtsPcm + ffmpeg, Silero, Whisper — streamed in real time.
 *
 *   npx ts-node --transpile-only scripts/rem-listen-e2e.ts [capture-id …]
 *
 * Prints when speech started/stopped, every live text, the final text and the
 * timings the plan asks for. No TMS server is started (no PTYs touched).
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RemListener } from '../src/rem/listener';
import { VadSidecar, vadAvailable } from '../src/rem/vad';
import { AdtsPcm } from '../src/audio/adts-pcm';
import { decodeToFloat32 } from '../src/audio/ffmpeg-decode';
import { encodeWav } from '../src/audio/dictation.segment';
import { transcribe, prewarm, shutdown } from '../src/audio/whisper-sidecar';

const CAPTURES = path.join(os.homedir(), '.tms-terminal', 'dictation-captures');
/** The loud-room recording of 05.12.: one sentence 7.6–9.2 s, repeated 15.0–16.9 s. */
const DEFAULT = [
  { id: 'rem-mx9qscsoom3g84', mode: 'free' as const, firstEnd: 9.2, quietUntil: 7.0 },
  { id: 'rem-mx9qscsoom3g84', mode: 'ptt' as const },
  { id: 'rem-mx9qs8pdyy8kl1', mode: 'ptt' as const },
  { id: 'rem-mx9qt34idul2fh', mode: 'ptt' as const },
];
const CHUNK_MS = 250;

function toAdts(wav: string): Buffer {
  const out = path.join(os.tmpdir(), `rem-bench-${process.pid}.aac`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-c:a', 'aac', '-b:a', '32k', '-ar', '16000', '-ac', '1', '-f', 'adts', out]);
  const b = fs.readFileSync(out); fs.unlinkSync(out);
  return b;
}

async function run(c: { id: string; mode: 'free' | 'ptt'; firstEnd?: number; quietUntil?: number }, vad: VadSidecar | null): Promise<string[]> {
  const file = fs.readdirSync(CAPTURES).find((f) => f.endsWith(`${c.id}.wav`));
  if (!file) return [`${c.id}: keine lokale Aufnahme`];
  const wav = path.join(CAPTURES, file);
  const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).toString());
  const adts = toAdts(wav);
  const t0 = Date.now();
  const at = () => (Date.now() - t0) / 1000;
  const ev: Array<{ t: number; type: string; text?: string; final?: boolean }> = [];
  const id = `rem-bench-${c.mode}-${Date.now()}`;
  const l = new RemListener({
    openPcm: () => new AdtsPcm((b) => decodeToFloat32(b, 'adts')),
    vad,
    transcribe: (s) => transcribe(encodeWav(s, 16000).toString('base64')),
    fix: (t) => t,
    send: (m) => {
      const p = m.payload as { text?: string; final?: boolean };
      if (m.type.startsWith('rem:')) ev.push({ t: at(), type: m.type, text: p.text, final: p.final });
      if (m.type === 'dictation:result') ev.push({ t: at(), type: m.type, text: p.text });
    },
    heard: (t) => ev.push({ t: at(), type: 'heard', text: t }),
    log: (m) => ev.push({ t: at(), type: 'log', text: m }),
    now: () => Date.now(),
  });
  l.handle({ type: 'dictation:start', payload: { id, format: 'adts', mode: c.mode } });
  const per = Math.ceil((adts.length / secs) * (CHUNK_MS / 1000));
  for (let off = 0; off < adts.length; off += per) {
    const want = t0 + (off / adts.length) * secs * 1000;
    if (want > Date.now()) await new Promise((r) => setTimeout(r, want - Date.now()));
    l.handle({ type: 'dictation:chunk', payload: { id, offset: off, data: adts.subarray(off, off + per).toString('base64') } });
  }
  const released = at();
  l.handle({ type: 'dictation:end', payload: { id, totalBytes: adts.length } });
  await l.idle();

  const lines = [`\n── ${c.id} (${c.mode}, ${secs.toFixed(1)} s) ──`];
  for (const e of ev) {
    if (e.type === 'rem:partial') lines.push(`${e.t.toFixed(2)}s  ${e.final ? 'FINAL ' : 'live  '} ${JSON.stringify(e.text)}`);
    else if (e.type !== 'heard' && e.type !== 'dictation:result') lines.push(`${e.t.toFixed(2)}s  ${e.type}${e.text ? ' ' + e.text : ''}`);
  }
  const started = ev.filter((e) => e.type === 'rem:speech_started');
  const stopped = ev.filter((e) => e.type === 'rem:speech_stopped');
  const finals = ev.filter((e) => e.type === 'rem:partial' && e.final && e.text);
  const firstLive = ev.find((e) => e.type === 'rem:partial' && !e.final && e.text);
  const verdict = (ok: boolean, what: string) => lines.push(`${ok ? '  ✔' : '  ✖'} ${what}`);
  if (c.mode === 'free') {
    const s0 = stopped[0];
    verdict(!!s0 && s0.t <= c.firstEnd! + 1.0, `Satzende erkannt ≤ 1,0 s nach dem Satz (${c.firstEnd} s): ${s0?.t.toFixed(2)} s`);
    verdict(!started.some((e) => e.t < c.quietUntil!), `kein Start durch Rauschen vor ${c.quietUntil} s`);
    verdict(!!firstLive && !!s0 && firstLive.t < s0.t, `Live-Text vor dem Satzende (${firstLive?.t.toFixed(2)} s)`);
    verdict(!!finals[0] && !!s0 && finals[0].t - s0.t <= 0.8, `Endergebnis ≤ 0,8 s nach dem Satzende (+${finals[0] && s0 ? (finals[0].t - s0.t).toFixed(2) : '?'} s)`);
  } else {
    const fin = finals.at(-1);
    verdict(!!fin && fin.t - released <= 0.6, `Loslassen → Text ≤ 0,6 s (+${fin ? (fin.t - released).toFixed(2) : '?'} s)`);
  }
  return lines;
}

(async () => {
  if (!vadAvailable()) console.log('⚠ Silero fehlt im .venv-mlx — Bank läuft mit Lautstärke');
  const vad = vadAvailable() ? new VadSidecar() : null;
  await prewarm();
  await transcribe(encodeWav(new Float32Array(16000), 16000).toString('base64')).catch(() => '');   // model loaded
  const pick = process.argv.slice(2);
  const cases = pick.length ? pick.map((id) => ({ id, mode: 'ptt' as const })) : DEFAULT;
  for (const c of cases) console.log((await run(c, vad)).join('\n'));
  vad?.dispose(); shutdown();
  process.exit(0);
})();

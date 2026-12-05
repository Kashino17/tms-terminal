import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import { logger } from '../utils/logger';

interface PendingRequest {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  onProgress?: (info: { chunk: number; total: number; text: string }) => void;
  audioBase64: string;
  options: TranscribeOptions;
  attempts: number;
  outputSeqAtArm: number;
}

// Watchdog: abort a request only if a single chunk makes no progress for this long.
// Each progress message resets the timer, so total audio length is irrelevant.
const CHUNK_STALL_TIMEOUT_MS = 45_000;
const SIDECAR_START_TIMEOUT_MS = 90_000;

// Find the server root (directory containing package.json) by walking up from __dirname.
function findServerRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 10; i++) {
    if (require('fs').existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__dirname, '..', '..');
}

const SERVER_ROOT = findServerRoot();
export const SIDECAR_DIR = path.join(SERVER_ROOT, 'audio');
const SIDECAR_SCRIPT = path.join(SIDECAR_DIR, 'whisper_sidecar_mlx.py');
export const VENV_PYTHON = path.join(SIDECAR_DIR, '.venv-mlx', 'bin', 'python3');

/** Kann dieses Gerät diktieren? mlx-whisper gibt es nur auf dem Mac, und nur mit
 *  eingerichteter .venv-mlx. Die App blendet das Mikro aus, wenn kein Gerät im
 *  Bund das meldet (`/health` → caps). */
export function dictationAvailable(
  script: string = SIDECAR_SCRIPT,
  python: string = VENV_PYTHON,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const fs = require('fs');
  // bin/provision.js leaves this file in the venv until every package is in.
  const unfinished = path.join(path.dirname(python), '..', '.unfinished');
  return platform === 'darwin' && fs.existsSync(script) && fs.existsSync(python) && !fs.existsSync(unfinished);
}

let sidecar: ChildProcess | null = null;
let lineBuffer = '';
let requestId = 0;
const pending = new Map<string, PendingRequest>();
let startPromise: Promise<void> | null = null;
// Bumped on ANY sidecar output. The sidecar is serial, so a request waiting in
// line sees no output of its own — but if the sidecar is still talking, it is
// alive and busy, not stuck.
let outputSeq = 0;

function ensureRunning(): Promise<void> {
  if (sidecar && !sidecar.killed) return Promise.resolve();
  if (startPromise) return startPromise;

  startPromise = new Promise<void>((resolve, reject) => {
    logger.info('[whisper] Starting sidecar...');

    const fs = require('fs');
    const pythonBin = fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : 'python3';
    logger.info(`[whisper] Using Python: ${pythonBin}`);

    const child = spawn(pythonBin, [SIDECAR_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let resolved = false;

    const startTimer = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      logger.warn(`[whisper] Sidecar start timed out after ${SIDECAR_START_TIMEOUT_MS / 1000}s; killing`);
      try { child.kill('SIGKILL'); } catch {}
      sidecar = null;
      startPromise = null;
      reject(new Error(`Whisper sidecar start timed out (${SIDECAR_START_TIMEOUT_MS / 1000}s)`));
    }, SIDECAR_START_TIMEOUT_MS);

    child.stderr?.on('data', (chunk: Buffer) => {
      outputSeq++;
      const text = chunk.toString();
      logger.info(`[whisper] ${text.trim()}`);
      if (!resolved && text.includes('Ready for requests')) {
        resolved = true;
        clearTimeout(startTimer);
        startPromise = null;
        sidecar = child;
        resolve();
      }
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      outputSeq++;
      lineBuffer += chunk.toString();
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const resp = JSON.parse(line);
          const id = resp.id as string;
          const req = pending.get(id);
          if (!req) continue;

          // Progress update (chunk completed but more to come) — reset the watchdog.
          if (resp.progress) {
            clearTimeout(req.timer);
            armWatchdog(id, req);
            req.onProgress?.({ chunk: resp.chunk, total: resp.total, text: resp.text ?? '' });
            continue; // Don't resolve yet — more chunks coming
          }

          pending.delete(id);
          clearTimeout(req.timer);
          if (resp.error) {
            req.reject(new Error(resp.error));
          } else {
            req.resolve(resp.text ?? '');
          }
        } catch {
          // ignore malformed lines
        }
      }
    });

    child.on('exit', (code) => {
      logger.warn(`[whisper] Sidecar exited with code ${code}`);
      clearTimeout(startTimer);

      if (!resolved) {
        resolved = true;
        if (sidecar === child) sidecar = null;
        startPromise = null; // our own start failed
        reject(new Error(`Whisper sidecar failed to start (exit ${code})`));
        return;
      }

      // A killed sidecar may exit AFTER a new one already took over (or is
      // starting): then this exit must not touch the new one or its requests.
      if (sidecar !== child) return;
      sidecar = null;
      for (const [, req] of pending) clearTimeout(req.timer);

      if (pending.size === 0) return;
      // Restart and retry each open request once.
      ensureRunning()
        .then(() => resendPending())
        .catch((err) => {
          for (const [id, req] of pending) {
            pending.delete(id);
            req.reject(new Error(`Whisper sidecar restart failed: ${err.message}`));
          }
        });
    });

    child.on('error', (err) => {
      logger.error(`[whisper] Failed to spawn sidecar: ${err.message}`);
      clearTimeout(startTimer);
      sidecar = null;
      startPromise = null;
      if (!resolved) {
        resolved = true;
        reject(new Error(`Whisper nicht verfuegbar: ${err.message}. Installieren mit: pip3 install openai-whisper torch`));
      }
    });
  });

  return startPromise;
}

export interface TranscribeOptions {
  language?: string;
  model?: string; // 'large-v3' | 'turbo' | 'medium'
  /** Vocabulary to listen for (the dictation dictionary). Without it the sidecar's fixed prompt applies. */
  prompt?: string;
  onProgress?: (info: { chunk: number; total: number; text: string }) => void;
}

function armWatchdog(id: string, req: PendingRequest): void {
  req.outputSeqAtArm = outputSeq;
  req.timer = setTimeout(() => {
    // Waiting in line behind a long, healthy request: keep waiting.
    if (outputSeq !== req.outputSeqAtArm && pending.has(id)) { armWatchdog(id, req); return; }
    pending.delete(id);
    req.reject(new Error(`Transkription Timeout (${CHUNK_STALL_TIMEOUT_MS / 1000}s). Chunk haengt oder Model zu langsam.`));
    // The sidecar works through requests one at a time: if it is stuck on this
    // one, every later request would queue behind it. Kill it — the exit
    // handler restarts it and resends the other open requests.
    const stuck = sidecar;
    if (stuck && !stuck.killed) {
      logger.warn(`[whisper] ${id} stalled ${CHUNK_STALL_TIMEOUT_MS / 1000}s — killing sidecar so later requests are not blocked`);
      stuck.kill('SIGKILL');
    }
  }, CHUNK_STALL_TIMEOUT_MS);
}

function writeRequest(id: string, req: PendingRequest): void {
  const payload = JSON.stringify({
    id,
    audio_base64: req.audioBase64,
    language: req.options.language ?? 'de',
    model: req.options.model,
    prompt: req.options.prompt || undefined,
  }) + '\n';
  sidecar!.stdin!.write(payload);
}

function resendPending(): void {
  for (const [id, req] of pending) {
    if (req.attempts >= 2) {
      pending.delete(id);
      req.reject(new Error('Whisper sidecar crashed repeatedly'));
      continue;
    }
    req.attempts += 1;
    clearTimeout(req.timer);
    armWatchdog(id, req);
    writeRequest(id, req);
    logger.info(`[whisper] Resent request ${id} (attempt ${req.attempts})`);
  }
}

export async function transcribe(audioBase64: string, options: TranscribeOptions = {}): Promise<string> {
  await ensureRunning();

  if (!sidecar?.stdin?.writable) {
    throw new Error('Whisper sidecar is not running');
  }

  const id = `req-${++requestId}`;

  logger.info(`[whisper] Transcription request ${id}: ${(audioBase64.length / 1024).toFixed(0)} KB Base64, stallTimeout=${CHUNK_STALL_TIMEOUT_MS / 1000}s, model=${options.model ?? 'default'}`);

  return new Promise<string>((resolve, reject) => {
    const req: PendingRequest = {
      resolve, reject, timer: null as unknown as NodeJS.Timeout,
      onProgress: options.onProgress,
      audioBase64, options, attempts: 1, outputSeqAtArm: outputSeq,
    };
    pending.set(id, req);
    armWatchdog(id, req);
    writeRequest(id, req);
  });
}

// Start the sidecar ahead of the first dictation so model load (and any
// iCloud re-download of evicted venv files) never eats into a user request.
export function prewarm(): Promise<void> {
  // Nothing set up yet (bin/provision.js is at it): a start now would only fail.
  if (!dictationAvailable()) return Promise.resolve();
  return ensureRunning().catch((err) => {
    logger.warn(`[whisper] Prewarm failed (will retry on first request): ${err.message}`);
  });
}

export function shutdown(): void {
  if (sidecar && !sidecar.killed) {
    sidecar.kill('SIGTERM');
    sidecar = null;
  }
}

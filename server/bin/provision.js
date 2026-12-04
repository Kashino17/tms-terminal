#!/usr/bin/env node
'use strict';
/**
 * Richtet alles ein, was der Rechner für Diktat und Vorlesen braucht — ohne dass
 * jemand einzeln etwas herunterladen muss:
 *
 *   Werkzeug (uv) → Python-Umgebung → ffmpeg → Sprachmodell → Vorlese-Stimme
 *
 * Läuft bei `setup`, nach jedem Serverstart (also auch nach `update`) und von Hand
 * mit `tms-terminal models`. Was schon da ist, wird nur geprüft. Ein Abbruch
 * schadet nicht: der nächste Lauf macht dort weiter (auch mitten im Modell).
 *
 * Nur macOS mit Apple-Chip: das Diktat rechnet mit MLX, das gibt es nur dort.
 *
 * `plan()` und `modelForMemory()` sind rein (src/utils/provision.test.ts).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const AUDIO = path.join(ROOT, 'audio');
const CONFIG_DIR = path.join(os.homedir(), '.tms-terminal');
const PRIVATE_BIN = path.join(CONFIG_DIR, 'bin');
const LOCK = path.join(CONFIG_DIR, 'provision.lock');
const LOG = path.join(CONFIG_DIR, 'models.log');
const STATE = path.join(CONFIG_DIR, 'models.json');

const PYTHON = '3.13';
const ATTEMPTS = 5;
const UV = {
  version: '0.13.12', // Prüfsumme aus der Veröffentlichung, fest eingetragen
  url: 'https://github.com/astral-sh/uv/releases/download/0.13.12/uv-aarch64-apple-darwin.tar.gz',
  sha256: 'd905e1a64548255c3ed1235fc933e5f7d0d5b7351d2b458c715d47577fe1412c',
};
const VOICE_MODEL = 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit';
const VOICE_WEIGHTS = ['model.safetensors', 'speech_tokenizer/model.safetensors'];
const GB = 1024 ** 3;

/** Das Modell, das zum Arbeitsspeicher passt: genau, aber ohne den Rechner auszubremsen. */
function modelForMemory(bytes) {
  return bytes >= 16 * GB - GB
    ? { repo: 'mlx-community/whisper-large-v3-mlx', weights: 'weights.npz', gb: 3.1 }
    : { repo: 'mlx-community/whisper-large-v3-turbo', weights: 'weights.safetensors', gb: 1.6 };
}

/** Was fehlt — in der Reihenfolge, in der es eingerichtet wird. */
function plan(have) {
  if (!have.supported) return [];
  const steps = [];
  const needVenv = !have.whisperVenv || (have.wantVoice && !have.voiceVenv) || !have.ffmpeg;
  if (needVenv && !have.uv) steps.push('uv');
  if (!have.whisperVenv) steps.push('whisperVenv');
  if (!have.ffmpeg) steps.push('ffmpeg');
  if (!have.whisperModel) steps.push('whisperModel');
  if (have.wantVoice) {
    if (!have.voiceVenv) steps.push('voiceVenv');
    if (!have.voiceModel) steps.push('voiceModel');
  }
  return steps;
}

const LABEL = {
  uv: 'Werkzeug zum Einrichten', whisperVenv: 'Diktat-Umgebung', ffmpeg: 'Ton-Umwandler (ffmpeg)',
  whisperModel: 'Sprachmodell fürs Diktat', voiceVenv: 'Vorlese-Umgebung', voiceModel: 'Stimme zum Vorlesen',
};

// ── Nachsehen ────────────────────────────────────────────────────────────────

const hubDir = () => process.env.HF_HUB_CACHE || path.join(process.env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface'), 'hub');

/** Ist das Modell VOLLSTÄNDIG da? Ein abgebrochener Download hat nur die kleinen Dateien. */
function modelReady(repo, weights, hub = hubDir()) {
  const snaps = path.join(hub, 'models--' + repo.replace('/', '--'), 'snapshots');
  let dirs = [];
  try { dirs = fs.readdirSync(snaps); } catch { return false; }
  return dirs.some((d) => {
    try { // statSync folgt dem Verweis auf die eigentliche Datei
      return [...[].concat(weights), 'config.json'].every((n) => fs.statSync(path.join(snaps, d, n)).size > 0);
    } catch { return false; }
  });
}

function findBin(name) {
  for (const dir of [...(process.env.PATH || '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), PRIVATE_BIN]) {
    if (!dir) continue;
    const p = path.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* nächster */ }
  }
  return null;
}

const venvDir = (kind) => path.join(AUDIO, `.venv-${kind}`);
const venvPython = (kind) => path.join(venvDir(kind), 'bin', 'python3');
/** Liegt sie, ist die Umgebung noch nicht fertig — der Server bietet Diktat dann nicht an. */
const unfinished = (kind) => path.join(venvDir(kind), '.unfinished');
const lockHash = (kind) => crypto.createHash('sha256').update(fs.readFileSync(path.join(AUDIO, `requirements-${kind}.lock`))).digest('hex');

function venvReady(kind, module) {
  const py = venvPython(kind);
  if (!fs.existsSync(py) || fs.existsSync(unfinished(kind))) return false;
  const stamp = path.join(venvDir(kind), '.requirements');
  let installed = '';
  try { installed = fs.readFileSync(stamp, 'utf8').trim(); } catch { /* ältere Einrichtung von Hand */ }
  if (installed === lockHash(kind)) return true;
  if (installed) return false; // neue Versionen verlangt
  // Von Hand eingerichtet (vor dieser Datei): läuft sie, bleibt sie wie sie ist.
  const r = spawnSync(py, ['-c', `import ${module}`], { timeout: 120000, stdio: 'ignore' });
  if (r.status !== 0) return false;
  try { fs.writeFileSync(stamp, lockHash(kind)); } catch { /* beim nächsten Mal wieder prüfen */ }
  return true;
}

function inspect() {
  const supported = os.platform() === 'darwin' && os.arch() === 'arm64';
  if (!supported) return { supported };
  const model = modelForMemory(os.totalmem());
  // Vorlesen braucht eine eigene Stimmaufnahme — ohne sie spricht das Handy selbst.
  const wantVoice = ['voice_24k_15s.wav', 'voice_24k_15s.txt'].every((f) => fs.existsSync(path.join(CONFIG_DIR, f)));
  return {
    supported, model, wantVoice,
    uv: !!findBin('uv'), ffmpeg: !!findBin('ffmpeg'),
    whisperVenv: venvReady('mlx', 'mlx_whisper'), whisperModel: modelReady(model.repo, model.weights),
    voiceVenv: wantVoice ? venvReady('tts', 'mlx_audio') : false,
    voiceModel: wantVoice ? modelReady(VOICE_MODEL, VOICE_WEIGHTS) : false,
  };
}

// ── Einrichten ───────────────────────────────────────────────────────────────

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    stdio: ['ignore', 'inherit', 'inherit'], timeout: 12 * 3600_000, ...opts,
    // Langsames Netz (unterwegs, Mobilfunk): lange warten, wenig gleichzeitig laden.
    env: { ...process.env, UV_HTTP_TIMEOUT: '600', UV_CONCURRENT_DOWNLOADS: '2', HF_HUB_DOWNLOAD_TIMEOUT: '120', HF_HUB_OFFLINE: '0' },
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} endete mit Fehler ${r.status ?? r.signal}`);
}

function installUv() {
  fs.mkdirSync(PRIVATE_BIN, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-uv-'));
  try {
    // Liegt neben der Einrichtung, damit ein abgebrochener Download weitergeht (-C -).
    const file = path.join(CONFIG_DIR, `uv-${UV.version}.tar.gz`);
    run('/usr/bin/curl', ['-fsSL', '--retry', '5', '--retry-all-errors', '-C', '-', '-o', file, UV.url]);
    const sum = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (sum !== UV.sha256) {
      fs.rmSync(file, { force: true }); // beim nächsten Mal ganz neu laden
      throw new Error('Prüfsumme von uv stimmt nicht — nicht eingerichtet');
    }
    run('/usr/bin/tar', ['-xzf', file, '-C', tmp]);
    fs.copyFileSync(path.join(tmp, 'uv-aarch64-apple-darwin', 'uv'), path.join(PRIVATE_BIN, 'uv'));
    fs.chmodSync(path.join(PRIVATE_BIN, 'uv'), 0o755);
    fs.rmSync(file, { force: true });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function buildVenv(kind) {
  const uv = findBin('uv');
  if (!uv) throw new Error('uv fehlt');
  // Nur eine NEUE Umgebung gilt als unfertig. Eine laufende, die bloß neue Versionen
  // bekommt, bleibt benutzbar — uv lädt erst alles und tauscht dann.
  if (!fs.existsSync(venvPython(kind))) {
    run(uv, ['venv', '--python', PYTHON, '--seed', venvDir(kind)]);
    fs.writeFileSync(unfinished(kind), '');
  }
  run(uv, ['pip', 'install', '--python', venvPython(kind), '-r', path.join(AUDIO, `requirements-${kind}.lock`)]);
  fs.writeFileSync(path.join(venvDir(kind), '.requirements'), lockHash(kind));
  fs.rmSync(unfinished(kind), { force: true });
}

/** ffmpeg ohne Homebrew: das fertige Programm aus dem Paket imageio-ffmpeg. */
function installFfmpeg() {
  const uv = findBin('uv');
  if (!uv) throw new Error('uv fehlt');
  const out = path.join(CONFIG_DIR, 'ffmpeg-pkg');
  run(uv, ['pip', 'install', '--python', venvPython('mlx'), '--target', out, '--no-deps', 'imageio-ffmpeg==0.6.0']);
  const dir = path.join(out, 'imageio_ffmpeg', 'binaries');
  const bin = fs.readdirSync(dir).find((n) => n.startsWith('ffmpeg'));
  if (!bin) throw new Error('ffmpeg nicht im Paket gefunden');
  fs.mkdirSync(PRIVATE_BIN, { recursive: true });
  fs.copyFileSync(path.join(dir, bin), path.join(PRIVATE_BIN, 'ffmpeg'));
  fs.chmodSync(path.join(PRIVATE_BIN, 'ffmpeg'), 0o755);
  fs.rmSync(out, { recursive: true, force: true });
}

function downloadModel(kind, repo) {
  run(venvPython(kind), ['-c', 'import sys; from huggingface_hub import snapshot_download; snapshot_download(repo_id=sys.argv[1])', repo]);
}

// ── Ablauf ───────────────────────────────────────────────────────────────────

function takeLock() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; } catch { /* belegt? */ }
  const pid = parseInt((() => { try { return fs.readFileSync(LOCK, 'utf8'); } catch { return ''; } })(), 10);
  try { process.kill(pid, 0); return false; } catch { /* der Lauf ist tot */ }
  fs.writeFileSync(LOCK, String(process.pid));
  return true;
}

function provision(say = console.log) {
  let have = inspect();
  if (!have.supported) { say('Diktat braucht einen Mac mit Apple-Chip — auf diesem Rechner gibt es nichts einzurichten.'); return true; }
  if (plan(have).length === 0) { say('✓ Alles da: Diktat' + (have.wantVoice ? ' und Vorlesen sind' : ' ist') + ' bereit.'); writeState(have, null); return true; }
  if (!takeLock()) { say('Die Einrichtung läuft schon im Hintergrund.'); return true; }
  const tries = {};
  const failed = new Set();
  try {
    // Nach jedem Schritt neu nachsehen: ein gelungener kann den nächsten erst möglich machen.
    for (;;) {
      have = inspect();
      const step = plan(have).find((s) => !failed.has(s));
      if (!step) break;
      const size = step === 'whisperModel' ? ` (${have.model.gb} GB)` : step === 'voiceModel' ? ' (2,9 GB)' : '';
      say(`⟳ ${LABEL[step]} wird eingerichtet${size} …`);
      writeState(have, step);
      try {
        if (step === 'uv') installUv();
        else if (step === 'whisperVenv') buildVenv('mlx');
        else if (step === 'ffmpeg') installFfmpeg();
        else if (step === 'whisperModel') downloadModel('mlx', have.model.repo);
        else if (step === 'voiceVenv') buildVenv('tts');
        else downloadModel('tts', VOICE_MODEL);
        if (plan(inspect()).includes(step)) throw new Error('ist danach immer noch unvollständig');
        say(`✓ ${LABEL[step]} fertig.`);
      } catch (e) {
        tries[step] = (tries[step] || 0) + 1;
        if (tries[step] >= ATTEMPTS) failed.add(step);
        say(`✗ ${LABEL[step]}: ${e.message}${failed.has(step) ? '' : ' — neuer Versuch, Geladenes bleibt erhalten'}`);
        if (!failed.has(step)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000 * tries[step]);
      }
    }
    writeState(inspect(), null);
  } finally { fs.rmSync(LOCK, { force: true }); }
  if (failed.size) { say('Nicht alles ließ sich einrichten. Der nächste Serverstart versucht es wieder — oder: tms-terminal models'); return false; }
  say('✓ Alles eingerichtet.');
  return true;
}

function writeState(have, step) {
  try {
    const { supported, model, ...rest } = have;
    fs.writeFileSync(STATE, JSON.stringify({ supported, model: model && model.repo, missing: plan(have), step, at: new Date().toISOString(), ...rest }, null, 2));
  } catch { /* nur eine Anzeige */ }
}

module.exports = { plan, modelForMemory, modelReady, inspect, provision, LABEL, LOG, UV };

if (require.main === module) {
  if (process.argv.includes('--background')) {
    // Leise: nur wenn etwas fehlt, entsteht ein Protokoll.
    const have = inspect();
    if (!have.supported || plan(have).length === 0) process.exit(0);
  }
  process.exit(provision((m) => console.log(`[${new Date().toLocaleTimeString('de-DE')}] ${m}`)) ? 0 : 1);
}

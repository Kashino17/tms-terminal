/**
 * Rem Live on the server: one terminal board for everyone, one RemSession per
 * app connection, and the glue to the rest of the server (terminals, screens,
 * the reader, the voice, and the ears: the room's microphone streams into a
 * RemListener per connection, which hands finished utterances to the session).
 */
import { ClipLibrary, type ClipKind } from './clips';
import * as fs from 'node:fs';
import { globalManager } from '../terminal/terminal.manager';
import { titleStore } from '../terminal/titles';
import { asPaste } from '../terminal/paste.policy';
import { classifyScreen } from '../notifications/prompt.classifier';
import { readAnswers } from '../reader';
import { prewarmVoice, remVoicePaths, synthesize } from '../voice/engine';
import { logger } from '../utils/logger';
import { pickModel, streamChat, spokeToSomeoneElse, summarizeTerminal, backchannelKind } from './llm';
import { TerminalBriefs } from './briefs';
import { VoiceIdSidecar, voiceIdAvailable } from './voiceid';
import { RemMemory } from './memory';
import { RemSession, type RemOut } from './session';
import { SpeechTracker } from './speaking';
import { TerminalBoard, type RemTerminal } from './terminals';
import { RemListener } from './listener';
import { VadSidecar, vadAvailable } from './vad';
import { AdtsPcm } from '../audio/adts-pcm';
import { decodeToFloat32 } from '../audio/ffmpeg-decode';
import { encodeWav } from '../audio/dictation.segment';
import { transcribe as whisperTranscribe } from '../audio/whisper-sidecar';

export interface SessionLike {
  open(greet?: boolean): void;
  close(): void;
  hear(text: string, opts?: { voice?: boolean }): void;
  stop(): void;
  played(seq: number): void;
  confirm(id: string, ok: boolean): void;
  /** He talked over her (optional: older stand-ins have none). */
  interrupt?(why?: 'stop' | 'talk'): void;
  /** A reaction clip while the room is open (he laughed over her words). */
  react?(kind: ClipKind): boolean;
  /** Her reaction clips to the phone (at room open). */
  sendClips?(): void;
  /** A pause in his telling: maybe her "mhm" (while he is still quiet). */
  backchannel?(partial: string, stillPaused: () => boolean): Promise<void>;
  dispose(): void;
  readonly isOpen: boolean;
}

type Out = RemOut | { type: 'rem:peer_action'; payload: { device: string; sessionId: string; action: string; data?: string } };
export interface SessionOpts {
  /** False while a foreground room is open and this is the floating bubble: one voice announces. */
  announce(): boolean;
}
export interface ListenerLike { handle(msg: { type?: unknown; payload?: unknown }): boolean; dispose(): void; paused?(): boolean }
/** What the ears need from the room: her voice right now, and a way to cut her off. */
export interface ListenerCtl {
  speaking(): string | null; recent(): string | null;
  interrupt(why?: 'stop' | 'talk'): void;
  /** Her voice quieter (on) / back to full (off) while someone talks over her. */
  duck(on: boolean): void;
  react(kind: 'laugh'): void;
  /** A pause in his longer telling. */
  pause(text: string, spokeMs: number): void;
}
interface HubDeps {
  session(send: (m: Out) => void, opts?: SessionOpts): SessionLike;
  /** The ears of one connection (default: a RemListener on Silero + Whisper). */
  listener?(send: (m: Out) => void, heard: (text: string) => void, ctl?: ListenerCtl): ListenerLike;
  setPeers(device: string, list: RemTerminal[]): void;
  /** Start loading the voice when a room opens (default: prewarmVoice). */
  prewarm?(): void;
  /** Server log (default: logger.info). */
  log?(line: string): void;
}

const SCREEN_POLL_MS = 1500;
const MODEL_CACHE_MS = 30_000;

// ── shared state ──

export const remBoard = new TerminalBoard({
  sessions: () => globalManager.listSessions().map((s) => ({ id: s.id, processName: s.processName })),
  title: (id) => titleStore.get(id) ?? null,
  device: 'Mac',
});
globalManager.onActivity((sid, a) => remBoard.noteActivity(sid, a));
for (const [sid, a] of Object.entries(globalManager.getActivities())) remBoard.noteActivity(sid, a);

const memory = new RemMemory();
/** Open rooms → true for the floating bubble (background), false for the app's room. */
const openRooms = new Map<SessionLike, boolean>();
const foregroundOpen = () => [...openRooms.values()].some((bg) => !bg);
let pollTimer: NodeJS.Timeout | null = null;

/**
 * While a room is open, every terminal's screen is classified — the same
 * judgement auto-approve uses — so Rem knows who waits or asks, and when the
 * question is gone again.
 */
const polledVersion = new Map<string, number>();
async function pollScreens(): Promise<void> {
  const alive = new Set<string>();
  for (const s of globalManager.listSessions()) {
    alive.add(s.id);
    // Nothing new on this screen since the last look: same judgement, no work (energy, 05.12.).
    const v = globalManager.screenVersion(s.id);
    if (v !== null && polledVersion.get(s.id) === v) continue;
    const screen = await globalManager.getScreen(s.id).catch(() => null);
    if (!screen) continue;
    if (v !== null) polledVersion.set(s.id, v);
    remBoard.notePrompt(s.id, classifyScreen(screen));
  }
  for (const id of polledVersion.keys()) if (!alive.has(id)) polledVersion.delete(id);
  briefs.tick();
}
function roomsChanged(): void {
  if (openRooms.size && !pollTimer) { pollTimer = setInterval(() => { void pollScreens(); }, SCREEN_POLL_MS); pollTimer.unref?.(); void pollScreens(); }
  if (!openRooms.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; polledVersion.clear(); briefs.stop(); }
}

let modelCache: { id: string | null; at: number } | null = null;
async function model(): Promise<string | null> {
  if (modelCache && Date.now() - modelCache.at < MODEL_CACHE_MS && modelCache.id) return modelCache.id;
  const id = await pickModel();
  modelCache = { id, at: Date.now() };
  return id;
}

/** What happened in a terminal lately, as text for the model (from the CLI's own log). */
async function readRecap(sid: string): Promise<string> {
  const s = globalManager.getSession(sid);
  if (!s) return '';
  const r = await readAnswers(sid, s.pty.pid);
  if (!r.answers.length) return r.reason === 'no-claude' ? 'In diesem Terminal läuft keine KI.' : 'Kein Verlauf gefunden.';
  const rounds = r.answers.slice(-3).map((a) => `Auftrag: ${a.prompt.slice(0, 300) || '(ohne)'}\nAntwort: ${a.md.slice(0, 1500)}`);
  const files = r.session?.files?.map((f) => f.path).slice(0, 15) ?? [];
  return `${r.cli ?? 'KI'}${r.open ? ' arbeitet noch' : ''}.\n\n${rounds.join('\n\n')}${files.length ? `\n\nGeänderte Dateien: ${files.join(', ')}` : ''}`;
}

/** The source for a brief: the CLI's own log (what was asked and answered) and the screen's end. */
async function briefSource(sid: string): Promise<string> {
  const recap = await readRecap(sid).catch(() => '');
  const screen = await globalManager.getScreen(sid).catch(() => null);
  const rows = (screen?.rows ?? []).map((r) => r.trimEnd()).filter((r) => r.trim()).slice(-25).join('\n');
  const log = /^(Kein Verlauf|In diesem Terminal läuft keine KI)/.test(recap) ? '' : recap;
  return `${log ? `${log.slice(-4000)}\n\n` : ''}${rows ? `Bildschirm jetzt:\n${rows}` : ''}`;
}

/** Rem's Lagebild: kept fresh while a room is open (pollScreens ticks it). */
const briefs = new TerminalBriefs({
  sessions: () => globalManager.listSessions().map((s) => s.id),
  version: (id) => globalManager.screenVersion(id),
  name: (id) => remBoard.find(id)?.name ?? id,
  source: briefSource,
  summarize: async (name, text, signal) => {
    const m = await model();
    if (!m) throw new Error('no model');
    return summarizeTerminal(m, name, text, signal);
  },
  now: () => Date.now(),
  log: (l) => logger.info(l),
});

/** The dictionary lives with the dictation (ws.handler); it hands it over at start-up. */
let dictionary: { prompt(): string; fix(t: string): string } = { prompt: () => '', fix: (t) => t };
export function setRemDictionary(d: typeof dictionary): void { dictionary = d; }

/** His voice print, one process for every connection (started on first use; off without the model). */
let voiceId: VoiceIdSidecar | null | undefined;
function sharedVoiceId(): VoiceIdSidecar | null {
  if (voiceId === undefined) {
    voiceId = voiceIdAvailable() ? new VoiceIdSidecar({ log: (m) => logger.warn(m) }) : null;
    logger.info(`[rem] voice id ${voiceId ? 'on' : 'off (model or sherpa-onnx missing)'}`);
  }
  return voiceId;
}

/** One Silero process for every connection (started on first use). */
let vad: VadSidecar | null | undefined;
function sharedVad(): VadSidecar | null {
  if (vad === undefined) vad = vadAvailable() ? new VadSidecar({ log: (m) => logger.warn(m) }) : null;
  return vad;
}

function realListener(send: (m: Out) => void, heard: (text: string) => void, ctl?: ListenerCtl): ListenerLike {
  return new RemListener({
    openPcm: () => new AdtsPcm((bytes) => decodeToFloat32(bytes, 'adts')),
    vad: sharedVad(),
    voice: sharedVoiceId(),
    transcribe: (samples) => whisperTranscribe(encodeWav(samples, 16000).toString('base64'), { prompt: dictionary.prompt() }),
    fix: (t) => dictionary.fix(t),
    send: (m) => send(m as unknown as Out),
    heard,
    log: (l) => logger.info(l),
    now: () => Date.now(),
    ...(ctl ? { speaking: ctl.speaking, recent: ctl.recent, interrupt: ctl.interrupt, duck: ctl.duck, react: ctl.react, pause: ctl.pause } : {}),
  });
}

let clipLib: ClipLibrary | null = null;
/** One clip library for all rooms (read once; a missing library is just empty). */
function sharedClips(): ClipLibrary {
  if (!clipLib) { clipLib = new ClipLibrary(); clipLib.load(); logger.info(`[rem] clips: ${clipLib.all().length} loaded`); }
  return clipLib;
}

function realSession(send: (m: Out) => void, opts?: SessionOpts): SessionLike {
  const voice = remVoicePaths();
  let refText = '';
  try { refText = fs.readFileSync(voice.refText, 'utf8').trim(); } catch { /* voice files missing: synth fails, subtitles remain */ }
  return new RemSession({
    send,
    clips: sharedClips(),
    backchannel: (m, c, p) => backchannelKind(m, c, p),
    model,
    llm: (req) => streamChat(req),
    elsewhere: (model, context, heard) => spokeToSomeoneElse(model, context, heard),
    brief: (id) => briefs.get(id),
    synth: (text, opts) => synthesize(text, opts),
    voice: { ref: voice.ref, refText },
    board: remBoard,
    memory,
    announce: opts?.announce,
    log: (l) => logger.info(l),
    toolBase: {
      board: remBoard,
      readRecap,
      screen: (sid) => globalManager.getScreen(sid).catch(() => null),
      recent: (sid) => globalManager.getRecent(sid).catch(() => null),
      press: (sid, key) => globalManager.write(sid, key),
      paste: async (sid, text) => {
        const enter = text.endsWith('\r');
        const body = enter ? text.slice(0, -1) : text;
        if (!globalManager.write(sid, asPaste(body, globalManager.wantsBracketedPaste(sid)))) return false;
        // Enter separately, after the terminal took the paste.
        if (enter) await new Promise((r) => setTimeout(r, 80)).then(() => globalManager.write(sid, '\r'));
        return true;
      },
      peerAction: (device, a) => send({ type: 'rem:peer_action', payload: { device, ...a } }),
    },
  });
}

const DEFAULT_DEPS: HubDeps = { session: realSession, listener: realListener, setPeers: (d, l) => remBoard.setPeers(d, l), prewarm: prewarmVoice };

/** Per app connection. `handle` returns false for messages that are not Rem's. */
export function createRemConnection(send0: (m: Out) => void, deps: HubDeps = DEFAULT_DEPS) {
  let session: SessionLike | null = null;
  /** What the phone plays of her voice: her ears tell her echo from him. */
  const voiceNow = new SpeechTracker();
  const send = (m: Out): void => {
    voiceNow.sent(m);
    if (m.type === 'rem:interrupt') voiceNow.stopped();
    send0(m);
  };
  /** This connection is the floating bubble outside the app (rem:open background). */
  let background = false;
  /** The phone keeps her clips per connection: sent once (≈ 0.5 MB), not at every room open. */
  let clipsSent = false;
  /** The bubble with "Meldungen vorlesen" off: Rem answers, but never speaks up on her own. */
  let quiet = false;
  const get = (): SessionLike => (session ??= deps.session(send, { announce: () => !quiet && (!background || !foregroundOpen()) }));
  const closeRoom = () => { if (session) { session.close(); openRooms.delete(session); roomsChanged(); } };
  const log = deps.log ?? ((l: string) => logger.info(l));
  let ears: ListenerLike | null = null;
  const listener = (): ListenerLike | null => {
    if (!ears && deps.listener) ears = deps.listener(send, (text) => {
      if (!session?.isOpen) return;
      log(`[rem] heard ${text.length} chars`);
      session.hear(text, { voice: true });
    }, {
      speaking: () => voiceNow.now(), recent: () => voiceNow.recent(),
      interrupt: (why) => {
        // Over her "mhm" (only a clip plays): nothing of her answer to cut — his turn just goes on.
        if (voiceNow.clipOnly()) { log(`[rem] talk over a clip (${why ?? 'talk'}) — no interruption`); send({ type: 'rem:duck', payload: { on: false } }); return; }
        voiceNow.stopped(); session?.interrupt?.(why);
      },
      duck: (on) => send({ type: 'rem:duck', payload: { on } }),
      react: (kind) => { session?.react?.(kind); },
      pause: (text) => { void session?.backchannel?.(text, () => ears?.paused?.() ?? false); },
    });
    return ears;
  };

  return {
    handle(msg: { type?: unknown; payload?: unknown }): boolean {
      if (typeof msg.type !== 'string') return false;
      // The microphone ("rem-…" uploads, hold released) goes to the ears first.
      if ((msg.type.startsWith('dictation:') || msg.type === 'rem:ptt_end') && listener()?.handle(msg)) return true;
      if (!msg.type.startsWith('rem:')) return false;
      const p = (msg.payload ?? {}) as Record<string, unknown>;
      switch (msg.type) {
        case 'rem:open': { deps.prewarm?.(); background = p.background === true; quiet = p.announce === false; log(`[rem] room open (${background ? 'bubble' : 'app'}${quiet ? ', quiet' : ''})`); const s = get(); s.open(p.greet === true); if (!clipsSent) { clipsSent = true; s.sendClips?.(); } openRooms.set(s, background); roomsChanged(); break; }
        case 'rem:close': log('[rem] room closed'); voiceNow.stopped(); closeRoom(); break;
        case 'rem:type': if (typeof p.text === 'string') get().hear(p.text.slice(0, 4000)); break;
        case 'rem:stop': voiceNow.stopped(); session?.stop(); break;
        case 'rem:forget': log('[rem] memory cleared'); memory.clear(); break;
        case 'rem:played': if (typeof p.seq === 'number') { voiceNow.played(p.seq); session?.played(p.seq); } break;
        case 'rem:confirm': if (typeof p.id === 'string') session?.confirm(p.id, p.ok === true); break;
        case 'rem:vad': {
          // The phone's microphone: why a recording ended and how loud the room was (the only window on the Fold's levels).
          const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : '?');
          log(`[rem] mic ${String(p.why ?? '?').slice(0, 10)} after ${n(p.ms)}ms — floor ${n(p.floor)} dB, voice ${n(p.speech)} dB, peak ${n(p.peak)} dB`);
          break;
        }
        case 'rem:log':
          // The phone's own diagnostics (recorder failures …): its only window into this log.
          if (typeof p.text === 'string') log(`[rem] phone: ${p.text.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
          break;
        case 'rem:peers':
          if (typeof p.device === 'string' && Array.isArray(p.terminals)) deps.setPeers(p.device.slice(0, 40), (p.terminals as RemTerminal[]).slice(0, 60));
          break;
        default: break;
      }
      return true;
    },
    dispose(): void {
      ears?.dispose(); ears = null;
      if (!session) return;
      openRooms.delete(session); roomsChanged();
      session.dispose(); session = null;
    },
  };
}

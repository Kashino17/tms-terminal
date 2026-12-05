/**
 * Rem Live on the server: one terminal board for everyone, one RemSession per
 * app connection, and the glue to the rest of the server (terminals, screens,
 * the reader, the voice, the dictation of the room's microphone).
 */
import * as fs from 'node:fs';
import { globalManager } from '../terminal/terminal.manager';
import { titleStore } from '../terminal/titles';
import { asPaste } from '../terminal/paste.policy';
import { classifyScreen } from '../notifications/prompt.classifier';
import { readAnswers } from '../reader';
import { prewarmVoice, remVoicePaths, synthesize } from '../voice/engine';
import { logger } from '../utils/logger';
import { pickModel, streamChat } from './llm';
import { RemMemory } from './memory';
import { RemSession, type RemOut } from './session';
import { TerminalBoard, type RemTerminal } from './terminals';

export interface SessionLike {
  open(greet?: boolean): void;
  close(): void;
  hear(text: string): void;
  stop(): void;
  played(seq: number): void;
  confirm(id: string, ok: boolean): void;
  dispose(): void;
  readonly isOpen: boolean;
}

type Out = RemOut | { type: 'rem:peer_action'; payload: { device: string; sessionId: string; action: string; data?: string } };
interface HubDeps {
  session(send: (m: Out) => void): SessionLike;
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
const openRooms = new Set<SessionLike>();
let pollTimer: NodeJS.Timeout | null = null;

/**
 * While a room is open, every terminal's screen is classified — the same
 * judgement auto-approve uses — so Rem knows who waits or asks, and when the
 * question is gone again.
 */
async function pollScreens(): Promise<void> {
  for (const s of globalManager.listSessions()) {
    const screen = await globalManager.getScreen(s.id).catch(() => null);
    if (screen) remBoard.notePrompt(s.id, classifyScreen(screen));
  }
}
function roomsChanged(): void {
  if (openRooms.size && !pollTimer) { pollTimer = setInterval(() => { void pollScreens(); }, SCREEN_POLL_MS); pollTimer.unref?.(); void pollScreens(); }
  if (!openRooms.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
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

function realSession(send: (m: Out) => void): SessionLike {
  const voice = remVoicePaths();
  let refText = '';
  try { refText = fs.readFileSync(voice.refText, 'utf8').trim(); } catch { /* voice files missing: synth fails, subtitles remain */ }
  return new RemSession({
    send,
    model,
    llm: (req) => streamChat(req),
    synth: (text, opts) => synthesize(text, opts),
    voice: { ref: voice.ref, refText },
    board: remBoard,
    memory,
    log: (l) => logger.info(l),
    toolBase: {
      board: remBoard,
      readRecap,
      screen: (sid) => globalManager.getScreen(sid).catch(() => null),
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

const DEFAULT_DEPS: HubDeps = { session: realSession, setPeers: (d, l) => remBoard.setPeers(d, l), prewarm: prewarmVoice };

/** Per app connection. `handle` returns false for messages that are not Rem's. */
export function createRemConnection(send: (m: Out) => void, deps: HubDeps = DEFAULT_DEPS) {
  let session: SessionLike | null = null;
  const get = (): SessionLike => (session ??= deps.session(send));
  const closeRoom = () => { if (session) { session.close(); openRooms.delete(session); roomsChanged(); } };

  return {
    handle(msg: { type?: unknown; payload?: unknown }): boolean {
      if (typeof msg.type !== 'string' || !msg.type.startsWith('rem:')) return false;
      const p = (msg.payload ?? {}) as Record<string, unknown>;
      switch (msg.type) {
        case 'rem:open': { deps.prewarm?.(); const s = get(); s.open(p.greet === true); openRooms.add(s); roomsChanged(); break; }
        case 'rem:close': closeRoom(); break;
        case 'rem:type': if (typeof p.text === 'string') get().hear(p.text.slice(0, 4000)); break;
        case 'rem:stop': session?.stop(); break;
        case 'rem:played': if (typeof p.seq === 'number') session?.played(p.seq); break;
        case 'rem:confirm': if (typeof p.id === 'string') session?.confirm(p.id, p.ok === true); break;
        case 'rem:vad': {
          // The phone's microphone: why a recording ended and how loud the room was (the only window on the Fold's levels).
          const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : '?');
          (deps.log ?? ((l: string) => logger.info(l)))(`[rem] mic ${String(p.why ?? '?').slice(0, 10)} after ${n(p.ms)}ms — floor ${n(p.floor)} dB, voice ${n(p.speech)} dB, peak ${n(p.peak)} dB`);
          break;
        }
        case 'rem:peers':
          if (typeof p.device === 'string' && Array.isArray(p.terminals)) deps.setPeers(p.device.slice(0, 40), (p.terminals as RemTerminal[]).slice(0, 60));
          break;
        default: break;
      }
      return true;
    },
    /** Every dictation event of this connection passes here; the room's microphone uses ids "rem-…". */
    dictation(ev: { type: string; payload: Record<string, unknown> }): void {
      if (ev.type !== 'dictation:result' || !session?.isOpen) return;
      const id = String(ev.payload.id ?? '');
      const text = String(ev.payload.text ?? '');
      if (id.startsWith('rem-') && text.trim()) { logger.info(`[rem] heard ${text.length} chars`); session.hear(text); }
    },
    dispose(): void {
      if (!session) return;
      openRooms.delete(session); roomsChanged();
      session.dispose(); session = null;
    },
  };
}

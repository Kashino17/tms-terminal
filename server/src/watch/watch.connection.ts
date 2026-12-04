/**
 * The watch channel: ws://host:8767/?token=…&role=watch
 *
 * A thin, separate connection for the Galaxy Watch. It never attaches to a
 * PTY (so it can never change a terminal's size or steal its output from the
 * phone); it only READS the rendered screen from the mirror and WRITES input.
 *
 * Server → watch
 *   { t:'list',   host, terms:[{ id, title, cli, state, task }] }      on connect + on change
 *   { t:'screen', id, rows, cols, prompt }                              open terminal, on change
 *   { t:'answer', id, ok, reason? }                                     result of an answer
 *   { t:'read',   id, answers:[{ prompt, md, at }], open, reason? }     the AI's last answers (book)
 * Watch → server
 *   { t:'open',   id|null }        follow this terminal's screen
 *   { t:'keys',   id, data }       raw keys (arrows, ^C, Esc, Tab, digits …)
 *   { t:'send',   id, text }       text + Enter
 *   { t:'answer', id, fp, i }      choose option i of the prompt with fingerprint fp
 *   { t:'read',   id }             last answers of the AI in this terminal
 */
import type WebSocket from 'ws';
import * as os from 'os';
import { globalManager } from '../terminal/terminal.manager';
import { titleStore } from '../terminal/titles';
import { asPaste } from '../terminal/paste.policy';
import { currentReaderWatch, readAnswers } from '../reader';
import { logger } from '../utils/logger';
import { checkAnswer, screenHash, watchScreen } from './watch.core';
import { registerWatchToken } from './watch.push';
import { announceSession, closeTerminalExternally, renameTerminal } from '../websocket/ws.handler';
import { isDeniedPath, isWithinHome, resolvePath } from '../files/file.handler';
import * as fsp from 'fs/promises';
import * as path from 'path';

const MAX_FILE = 48_000;
const TEXT_EXT = /\.(md|txt|json|ts|tsx|js|jsx|mjs|cjs|py|kt|kts|java|swift|sh|zsh|yml|yaml|toml|ini|env\.example|css|scss|html|xml|sql|go|rs|rb|php|c|h|cpp|hpp|gradle|properties|log|csv|lock)$/i;

async function listDir(raw: string): Promise<unknown> {
  const dir = resolvePath(raw || '~');
  if (!isWithinHome(dir) || isDeniedPath(dir)) return { t: 'files', path: raw, error: 'Kein Zugriff' };
  try {
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    const items = await Promise.all(ents
      .filter((e) => !e.name.startsWith('.'))
      .map(async (e) => {
        const full = path.join(dir, e.name);
        let size = 0, mod = 0, isDir = e.isDirectory();
        try { const st = await fsp.stat(full); size = st.size; mod = st.mtimeMs; isDir = st.isDirectory(); } catch { /* broken link */ }
        return { name: e.name, dir: isDir, size, mod };
      }));
    items.sort((a, b) => (a.dir === b.dir ? b.mod - a.mod : a.dir ? -1 : 1));
    const home = os.homedir();
    const shown = dir === home ? '~' : dir.startsWith(home + path.sep) ? '~/' + path.relative(home, dir) : dir;
    return { t: 'files', path: shown, items: items.slice(0, 200) };
  } catch (err) {
    return { t: 'files', path: raw, error: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'Ordner fehlt' : 'Nicht lesbar' };
  }
}

async function readText(raw: string): Promise<unknown> {
  const file = resolvePath(raw);
  if (!isWithinHome(file) || isDeniedPath(file)) return { t: 'file', path: raw, error: 'Kein Zugriff' };
  try {
    const st = await fsp.stat(file);
    if (st.isDirectory()) return { t: 'file', path: raw, error: 'Ist ein Ordner' };
    if (!TEXT_EXT.test(file) && st.size > 4096) return { t: 'file', path: raw, error: 'Kein Text' };
    const fh = await fsp.open(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, MAX_FILE));
      await fh.read(buf, 0, buf.length, 0);
      if (buf.includes(0)) return { t: 'file', path: raw, error: 'Kein Text' };
      return { t: 'file', path: raw, text: buf.toString('utf8'), cut: st.size > MAX_FILE };
    } finally { await fh.close(); }
  } catch {
    return { t: 'file', path: raw, error: 'Nicht lesbar' };
  }
}

export function isWatchRequest(url: string | undefined): boolean {
  if (!url) return false;
  const q = url.indexOf('?');
  if (q < 0) return false;
  return new URLSearchParams(url.slice(q + 1)).get('role') === 'watch';
}

const SCREEN_POLL_MS = 500;
const LIST_POLL_MS = 1500;
const MAX_INPUT = 16_384;

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length < 50 && !!globalManager.getSession(id);
}

function list(): unknown {
  const clis = currentReaderWatch()?.all() ?? {};
  const acts = globalManager.getActivities();
  const titles = titleStore.all();
  return {
    t: 'list',
    host: os.hostname().replace(/\.local$/, ''),
    platform: process.platform,
    terms: globalManager.listSessions()
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((s, i) => ({
        id: s.id,
        title: titles[s.id] || `Terminal ${i + 1}`,
        cli: clis[s.id] ?? null,
        state: acts[s.id]?.state ?? null,
        task: acts[s.id]?.task ?? '',
      })),
  };
}

export function handleWatchConnection(ws: WebSocket, ip: string): void {
  logger.success(`Watch connected: ${ip}`);
  let open: string | null = null;
  let lastScreen = '';
  let lastList = '';
  let busy = false;

  const send = (msg: unknown): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  const pushList = (force = false): void => {
    const l = list();
    const s = JSON.stringify(l);
    if (force || s !== lastList) { lastList = s; send(l); }
  };

  const pushScreen = async (force = false): Promise<void> => {
    if (!open || busy) return;
    busy = true;
    try {
      const id = open;
      const screen = await globalManager.getScreen(id);
      if (!screen || id !== open) return;
      const w = watchScreen(screen);
      const h = screenHash(w);
      if (force || h !== lastScreen) { lastScreen = h; send({ t: 'screen', id, ...w }); }
    } catch (err) {
      logger.warn(`Watch: screen failed: ${(err as Error).message}`);
    } finally {
      busy = false;
    }
  };

  pushList(true);
  const listTimer = setInterval(() => pushList(), LIST_POLL_MS);
  const screenTimer = setInterval(() => { void pushScreen(); }, SCREEN_POLL_MS);

  ws.on('message', (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    switch (msg.t) {
      case 'open': {
        open = validId(msg.id) ? msg.id : null;
        lastScreen = '';
        void pushScreen(true);
        break;
      }
      case 'keys': {
        if (!validId(msg.id) || typeof msg.data !== 'string' || msg.data.length > MAX_INPUT) return;
        globalManager.write(msg.id, msg.data);
        setTimeout(() => { void pushScreen(); }, 60);
        break;
      }
      case 'send': {
        if (!validId(msg.id) || typeof msg.text !== 'string' || msg.text.length > MAX_INPUT) return;
        const id = msg.id;
        globalManager.write(id, asPaste(msg.text, globalManager.wantsBracketedPaste(id)));
        // Enter separately: TUIs treat text+CR in one chunk as a paste with a newline.
        setTimeout(() => { globalManager.write(id, '\r'); }, 120);
        break;
      }
      case 'answer': {
        if (typeof msg.fp !== 'string' || typeof msg.i !== 'number') return;
        // Terminal closed meanwhile: say so (a notification button waits for this answer).
        if (!validId(msg.id)) { send({ t: 'answer', id: msg.id, ok: false, reason: 'gone' }); return; }
        const id = msg.id, fp = msg.fp, i = msg.i;
        void globalManager.getScreen(id).then((screen) => {
          const res = checkAnswer(screen, fp, i);
          if (res.ok) {
            globalManager.write(id, res.keys);
            send({ t: 'answer', id, ok: true });
          } else {
            logger.info(`Watch: answer not typed (${res.reason})`);
            send({ t: 'answer', id, ok: false, reason: res.reason });
          }
          setTimeout(() => { void pushScreen(true); }, 80);
        });
        break;
      }
      case 'read': {
        if (!validId(msg.id)) return;
        const id = msg.id;
        const session = globalManager.getSession(id);
        if (!session) return;
        void readAnswers(id, session.pty.pid).then((r) => {
          send({
            t: 'read', id, open: r.open, reason: r.reason ?? null,
            answers: r.answers.slice(-6).map((a) => ({ prompt: a.prompt.slice(0, 600), md: a.md.slice(0, 12_000), at: a.at })),
          });
        }).catch(() => send({ t: 'read', id, open: false, reason: 'error', answers: [] }));
        break;
      }
      case 'push': {
        if (typeof msg.token === 'string') registerWatchToken(msg.token);
        break;
      }
      case 'rename': {
        if (!validId(msg.id) || typeof msg.title !== 'string') return;
        if (renameTerminal(msg.id, msg.title)) pushList(true);
        break;
      }
      case 'new': {
        try {
          const session = globalManager.createSession({ cols: 100, rows: 40 }, () => {}, () => {});
          const title = typeof msg.title === 'string' ? msg.title : '';
          if (title.trim()) renameTerminal(session.id, title);
          announceSession(session.id, title.trim() || null);
          if (typeof msg.cmd === 'string' && msg.cmd.trim()) {
            const cmd = msg.cmd.slice(0, 500);
            setTimeout(() => { globalManager.write(session.id, cmd + '\r'); }, 600);
          }
          pushList(true);
          send({ t: 'new', id: session.id });
        } catch (err) {
          send({ t: 'new', error: (err as Error).message });
        }
        break;
      }
      case 'close': {
        if (!validId(msg.id)) return;
        if (open === msg.id) open = null;
        closeTerminalExternally(msg.id);
        pushList(true);
        break;
      }
      case 'files': {
        void listDir(typeof msg.path === 'string' ? msg.path : '~').then(send);
        break;
      }
      case 'file': {
        if (typeof msg.path !== 'string') return;
        void readText(msg.path).then(send);
        break;
      }
      default:
        break;
    }
  });

  ws.on('close', () => {
    clearInterval(listTimer);
    clearInterval(screenTimer);
    logger.info(`Watch disconnected: ${ip}`);
  });
}

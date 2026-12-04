/**
 * Notifications for the watch, independent of the phone app.
 *
 * A global look at every terminal (not tied to any connection): when a prompt
 * stays open (the server's auto-approve did not take it within ~2 s) or an AI
 * finishes, the watch gets a DATA-only FCM message and builds the notification
 * itself — with Ja/Nein actions that carry the prompt's fingerprint, so the
 * stale-prompt guard covers answers from the notification as well.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { globalManager } from '../terminal/terminal.manager';
import { titleStore } from '../terminal/titles';
import { fcmService } from '../notifications/fcm.service';
import { logger } from '../utils/logger';
import { watchScreen } from './watch.core';
import { decidePush, type PushMemory } from './watch.push.core';

const FILE = path.join(os.homedir(), '.tms-terminal', 'watch-push.json');
const POLL_MS = 1500;
const MAX_TOKENS = 4;

let tokens: string[] = [];
try { tokens = JSON.parse(fs.readFileSync(FILE, 'utf8')).tokens ?? []; } catch { /* none yet */ }

function save(): void {
  try { fs.writeFileSync(FILE, JSON.stringify({ tokens }, null, 2)); } catch (err) { logger.warn(`Watch push: save failed: ${(err as Error).message}`); }
}

export function registerWatchToken(token: string): void {
  if (!token || token.length > 400 || tokens.includes(token)) return;
  tokens = [token, ...tokens].slice(0, MAX_TOKENS);
  save();
  logger.success('Watch: push token registered');
  start();
}

function label(id: string): string {
  const list = globalManager.listSessions().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return titleStore.all()[id] || `Terminal ${list.findIndex((s) => s.id === id) + 1}`;
}

async function sendAll(data: Record<string, string>): Promise<void> {
  for (const t of [...tokens]) {
    try { await fcmService.sendData(t, data); }
    catch (err) {
      const msg = (err as Error).message;
      logger.warn(`Watch push failed: ${msg}`);
      if (/not-registered|invalid-registration|registration-token-not-registered|invalid-argument/i.test(msg)) {
        tokens = tokens.filter((x) => x !== t); save();
      }
    }
  }
}

const memory = new Map<string, PushMemory>();
let timer: NodeJS.Timeout | null = null;
let stopActivity: (() => void) | null = null;
const lastState = new Map<string, string>();

function start(): void {
  if (timer || tokens.length === 0) return;
  timer = setInterval(() => { void tick(); }, POLL_MS);
  timer.unref();
  // "fertig": an AI that was working is done now.
  stopActivity = globalManager.onActivity((sid, act) => {
    const prev = lastState.get(sid);
    const now = act?.state ?? '';
    lastState.set(sid, now);
    if (prev === 'working' && now === 'done') {
      void sendAll({ type: 'done', id: sid, title: label(sid), task: (act?.task ?? '').slice(0, 120) });
    }
  });
}

let busy = false;
async function tick(): Promise<void> {
  if (busy || tokens.length === 0) return;
  busy = true;
  try {
    const now = Date.now();
    const live = new Set<string>();
    for (const s of globalManager.listSessions()) {
      live.add(s.id);
      const screen = await globalManager.getScreen(s.id);
      const p = screen ? watchScreen(screen).prompt : null;
      const { memory: next, push } = decidePush(memory.get(s.id), p?.fp ?? null, now);
      memory.set(s.id, next);
      if (push && p) {
        logger.info(`Watch push: ${label(s.id)} wartet`);
        void sendAll({
          type: 'prompt', id: s.id, title: label(s.id), kind: p.kind, fp: p.fp,
          q: p.question.slice(0, 200),
          opts: JSON.stringify(p.options.slice(0, 4).map((o) => o.text.slice(0, 60))),
        });
      }
    }
    for (const id of [...memory.keys()]) if (!live.has(id)) memory.delete(id);
  } catch (err) {
    logger.warn(`Watch push tick: ${(err as Error).message}`);
  } finally {
    busy = false;
  }
}

export function startWatchPush(): void { start(); }
export function stopWatchPush(): void { if (timer) clearInterval(timer); timer = null; stopActivity?.(); stopActivity = null; }
start(); // tokens from disk: keep watching across restarts

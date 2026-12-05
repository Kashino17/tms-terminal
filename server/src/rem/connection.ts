/**
 * The floating Rem bubble outside the app (`?role=rem`): a lean socket of its
 * own, like the dictation bubble's — it lives in the accessibility service's
 * process, which has no React Native and no app connection. Auth happens at the
 * upgrade, like for every role.
 */
import type WebSocket from 'ws';
import { ConnectionRateLimiter } from '../websocket/rate-limiter';
import { logger } from '../utils/logger';
import { createRemConnection } from './hub';

type Conn = { handle(msg: { type?: unknown; payload?: unknown }): boolean; dispose(): void };

export function isRemRequest(url: string | undefined): boolean {
  if (!url) return false;
  const q = url.indexOf('?');
  return q >= 0 && new URLSearchParams(url.slice(q + 1)).get('role') === 'rem';
}

export function handleRemConnection(
  ws: WebSocket,
  ip: string,
  create: (send: (m: unknown) => void) => Conn = (send) => createRemConnection(send),
  log: (m: string) => void = (m) => logger.info(m),
): void {
  log(`[rem] bubble connected: ${ip}`);
  const limiter = new ConnectionRateLimiter();
  const rem = create((m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); });
  ws.on('message', (raw: Buffer) => {
    let msg: { type?: unknown; payload?: unknown };
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (typeof msg?.type !== 'string' || !limiter.consume(msg.type)) return;
    rem.handle(msg);
  });
  ws.on('close', () => { rem.dispose(); log(`[rem] bubble disconnected: ${ip}`); });
  // Without a listener an 'error' is thrown and the process-wide handler takes the server down.
  ws.on('error', (err: Error) => log(`[rem] bubble socket error from ${ip}: ${err.message}`));
}

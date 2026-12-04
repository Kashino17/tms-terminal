/**
 * Codex CLI: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.
 *
 * Shapes verified against real logs (codex 0.14x):
 *   {type:'session_meta', payload:{cwd, source:'cli'|'vscode'…}}
 *   {type:'event_msg', payload:{type:'task_started', turn_id}}
 *   {type:'event_msg', payload:{type:'item_completed', item:{type:'UserMessage'|'AgentMessage'|'CommandExecution'|'FileChange'|'WebSearch'|…}}}
 *   {type:'event_msg', payload:{type:'task_complete', last_agent_message}}
 * CommandExecution.parsed_cmd already says read / search / list_files.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Parsed, Round, Step, FileDiff } from './types';
import { parseUnified, snippetHunk } from './diff';
import { MAX_ANSWERS, MAX_ANSWER_CHARS, MAX_STEPS, tailOut } from './transcript';

export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/** First line of a file (session_meta), without reading the whole log. */
function firstLine(file: string): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const s = buf.subarray(0, n).toString('utf8');
    const nl = s.indexOf('\n');
    return nl < 0 ? s : s.slice(0, nl);
  } finally { fs.closeSync(fd); }
}

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** Newest Codex log whose session works in `cwd` (cwd unknown: the newest at all). */
export function findCodexLog(cwd: string | null, since = 0, home = codexHome()): string | null {
  const root = path.join(home, 'sessions');
  const files: Array<{ f: string; t: number }> = [];
  const walk = (dir: string, depth: number): void => {
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    // newest folders first; three levels: year, month, day
    names.sort().reverse();
    for (const n of depth < 3 ? names.slice(0, depth === 2 ? 14 : 3) : names) {
      const p = path.join(dir, n);
      if (depth < 3) walk(p, depth + 1);
      else if (n.endsWith('.jsonl')) { try { files.push({ f: p, t: fs.statSync(p).mtimeMs }); } catch { /* gone */ } }
    }
  };
  walk(root, 0);
  files.sort((a, b) => b.t - a.t);
  for (const { f, t } of files.slice(0, 300)) {
    if (t < since) break;
    if (!cwd) return f;
    try {
      const meta = JSON.parse(firstLine(f)) as { payload?: { cwd?: string } };
      if (meta.payload?.cwd && same(meta.payload.cwd, cwd)) return f;
    } catch { /* not a session file */ }
  }
  return null;
}

interface Work { prompt: string; md: string; at: number; startAt: number; ended: boolean; steps: Step[]; patches: FileDiff[]; said: string[] }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
function textParts(c: unknown): string {
  if (!Array.isArray(c)) return str(c);
  return c.map((b) => (b && typeof b === 'object' ? str((b as { text?: unknown }).text) : '')).filter(Boolean).join('\n');
}
function shellCmd(cmd: unknown): string {
  if (Array.isArray(cmd)) {
    const a = cmd.map(String);
    const i = a.findIndex((x) => x === '-lc' || x === '-c' || x === '-Command');
    return i >= 0 && a[i + 1] ? a[i + 1] : a.join(' ');
  }
  return str(cmd);
}
function durMs(d: unknown): number | undefined {
  if (typeof d === 'number') return d;
  if (d && typeof d === 'object') { const o = d as { secs?: number; nanos?: number }; return (o.secs || 0) * 1000 + Math.round((o.nanos || 0) / 1e6); }
  return undefined;
}

export function parseCodex(jsonl: string): Parsed {
  const rounds: Work[] = [];
  let cur: Work | null = null;
  let cwd: string | undefined;
  const start = (at: number): Work => { const w: Work = { prompt: '', md: '', at: 0, startAt: at, ended: false, steps: [], patches: [], said: [] }; rounds.push(w); return w; };

  for (const line of jsonl.split('\n')) {
    if (!line) continue;
    if (!line.includes('"event_msg"') && !line.includes('"session_meta"')) continue;
    let o: { type?: string; timestamp?: string; payload?: Record<string, unknown> };
    try { o = JSON.parse(line); } catch { continue; }
    const p = o.payload || {};
    const at = o.timestamp ? Date.parse(o.timestamp) || 0 : 0;
    if (o.type === 'session_meta') { if (typeof p.cwd === 'string') cwd = p.cwd; continue; }
    const t = p.type;
    if (t === 'task_started') { cur = start(at); continue; }
    if (t === 'task_complete' || t === 'turn_aborted') {
      if (!cur) continue;
      cur.ended = true;
      const last = str(p.last_agent_message);
      if (last && !cur.md) cur.md = last;
      if (!cur.at) cur.at = at;
      continue;
    }
    if (t !== 'item_completed') continue;
    const it = (p.item || {}) as Record<string, unknown>;
    if (!cur) cur = start(at);
    const push = (s: Step): void => { if (cur && cur.steps.length < MAX_STEPS) cur.steps.push(s); };
    switch (it.type) {
      case 'UserMessage': { if (!cur.prompt) cur.prompt = textParts(it.content).trim().slice(0, 4000); break; }
      case 'AgentMessage': {
        const text = textParts(it.content).trim();
        if (!text) break;
        if (it.phase === 'final_answer') { cur.md = cur.md ? cur.md + '\n\n' + text : text; cur.at = at; }
        else { push({ k: 'say', text: text.slice(0, 600), at }); cur.said.push(text); }
        break;
      }
      case 'CommandExecution': {
        const parsed = Array.isArray(it.parsed_cmd) ? it.parsed_cmd as Array<Record<string, unknown>> : [];
        const kinds = parsed.map((x) => x.type);
        const exit = it.exit_code === null || it.exit_code === undefined ? null : Number(it.exit_code);
        if (parsed.length && kinds.every((k) => k === 'read')) {
          for (const x of parsed) push({ k: 'read', path: str(x.path) || str(x.name) || str(x.cmd), at });
        } else if (parsed.length && kinds.every((k) => k === 'search' || k === 'list_files')) {
          for (const x of parsed) {
            if (x.type === 'search') push({ k: 'search', q: str(x.query) || str(x.cmd), info: str(x.path) || undefined, at });
            else push({ k: 'read', path: str(x.path) || '.', info: 'Ordner', at });
          }
        } else {
          push({ k: 'run', cmd: shellCmd(it.command), exit: Number.isFinite(exit as number) ? exit : null, ms: durMs(it.duration), out: tailOut(str(it.aggregated_output) || str(it.formatted_output)), at });
        }
        break;
      }
      case 'FileChange': {
        const changes = (it.changes || {}) as Record<string, { type?: string; unified_diff?: string; content?: string; move_path?: string | null }>;
        for (const [file, c] of Object.entries(changes)) {
          if (c.type === 'add') {
            push({ k: 'create', path: file, at });
            cur.patches.push({ path: file, status: 'A', hunks: [snippetHunk('', str(c.content).replace(/\n$/, ''), 1)] });
          } else if (c.type === 'delete') {
            push({ k: 'delete', path: file, at });
            cur.patches.push({ path: file, status: 'D', hunks: c.content ? [snippetHunk(str(c.content).replace(/\n$/, ''), '', 1)] : [] });
          } else {
            push({ k: 'edit', path: file, at });
            const files = parseUnified(`diff --git a/x b/x\n${str(c.unified_diff)}`);
            cur.patches.push({ path: file, status: 'M', hunks: files[0]?.hunks || [] });
          }
        }
        break;
      }
      case 'WebSearch': push({ k: 'web', url: str(it.query), info: 'Websuche', at }); break;
      case 'Extension': if (String(it.kind || '').startsWith('web')) push({ k: 'web', url: str(it.query), info: 'Websuche', at }); break;
      case 'McpToolCall': push({ k: 'say', text: 'Werkzeug: ' + [str(it.server), str(it.tool)].filter(Boolean).join(' › '), at }); break;
      default: break;
    }
  }

  const out: Round[] = [];
  let open = false;
  rounds.forEach((r, i) => {
    const isLast = i === rounds.length - 1;
    const md = r.md || (r.ended && r.said.length ? r.said[r.said.length - 1] : '');
    if (!md) { if (isLast && !r.ended) open = true; return; }
    out.push({ prompt: r.prompt, md: md.length > MAX_ANSWER_CHARS ? md.slice(0, MAX_ANSWER_CHARS) + '\n\n… (gekürzt)' : md, at: r.at, startAt: r.startAt, steps: r.steps, patches: r.patches });
  });
  return { rounds: out.slice(-MAX_ANSWERS), open, cwd };
}

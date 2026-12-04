/**
 * OpenCode: one SQLite database, ~/.local/share/opencode/opencode.db.
 *
 * Shape verified against a real database (opencode 2.2):
 *   session_v2(id, directory, time_updated)
 *   session_message(session_id, type 'user'|'assistant'|…, seq, data JSON)
 *     user:      {text, time:{created}}
 *     assistant: {time:{created,completed}, content:[{type:'text'|'reasoning'|'tool', name, state:{status,input,content,metadata}}]}
 * Read with node:sqlite (Node 22.5+), read-only; without it the reader says so.
 */
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import type { Parsed, Round, Step, FileDiff } from './types';
import { parseUnified, snippetHunk } from './diff';
import { MAX_ANSWERS, MAX_ANSWER_CHARS, MAX_STEPS, tailOut } from './transcript';

export function opencodeDb(env: NodeJS.ProcessEnv = process.env): string {
  const data = env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(data, 'opencode', 'opencode.db');
}

export interface Row { type: string; data: string }

type Db = { prepare(sql: string): { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown }; close(): void };
function openDb(file: string): Db | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string, o: object) => Db };
    return new DatabaseSync(file, { readOnly: true });
  } catch { return null; }
}

/** The rows of the newest OpenCode session working in `cwd`. null = no database / no sqlite. */
export function readOpencode(cwd: string | null, file = opencodeDb()): { rows: Row[]; cwd?: string } | null {
  if (!fs.existsSync(file)) return null;
  const db = openDb(file);
  if (!db) return null;
  try {
    const s = (cwd
      ? db.prepare('select id, directory from session_v2 where directory = ? order by time_updated desc limit 1').get(cwd)
      : db.prepare('select id, directory from session_v2 order by time_updated desc limit 1').get()) as { id: string; directory: string } | undefined;
    if (!s) return { rows: [] };
    const rows = db.prepare('select type, data from session_message where session_id = ? order by seq desc limit 4000').all(s.id) as Row[];
    return { rows: rows.reverse(), cwd: s.directory };
  } catch { return { rows: [] }; } finally { try { db.close(); } catch { /* */ } }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
function partText(c: unknown): string {
  if (!Array.isArray(c)) return str(c);
  return c.map((b) => (b && typeof b === 'object' ? str((b as { text?: unknown }).text) : '')).join('\n');
}

interface Part { type?: string; text?: string; name?: string; state?: { status?: string; input?: Record<string, unknown>; content?: unknown; metadata?: Record<string, unknown> }; time?: { created?: number } }

function toolSteps(p: Part, at: number, patches: FileDiff[]): Step[] {
  const st = p.state || {}; const a = st.input || {}; const md = st.metadata || {};
  const fp = str(a.path) || str(a.filePath) || str(a.file_path);
  switch (p.name) {
    case 'shell': case 'bash': {
      const exit = typeof md.exit === 'number' ? md.exit : (st.status === 'error' ? 1 : 0);
      return [{ k: 'run', cmd: str(a.command), exit, out: tailOut(partText(st.content)), at }];
    }
    case 'read': return [{ k: 'read', path: fp, at }];
    case 'list': return [{ k: 'read', path: fp || '.', info: 'Ordner', at }];
    case 'grep': return [{ k: 'search', q: str(a.pattern), info: typeof md.matches === 'number' ? md.matches + ' Treffer' : undefined, at }];
    case 'glob': return [{ k: 'search', q: str(a.pattern), at }];
    case 'edit': case 'patch': case 'multiedit': {
      if (st.status === 'error') return [];
      const files = Array.isArray(md.files) ? md.files as Array<{ file?: string; patch?: string; status?: string }> : [];
      if (files.length) {
        return files.map((f) => {
          const parsed = parseUnified(`diff --git a/x b/x\n${str(f.patch).replace(/^Index:.*\n=+\n/m, '')}`);
          const status = f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : 'M';
          const file = f.file || fp;
          patches.push({ path: file, status, hunks: parsed[0]?.hunks || [] });
          return { k: status === 'A' ? 'create' as const : status === 'D' ? 'delete' as const : 'edit' as const, path: file, at };
        });
      }
      patches.push({ path: fp, status: 'M', hunks: [snippetHunk(str(a.oldString), str(a.newString))] });
      return [{ k: 'edit', path: fp, at }];
    }
    case 'write': {
      if (st.status === 'error') return [];
      patches.push({ path: fp, status: 'A', hunks: [snippetHunk('', str(a.content).replace(/\n$/, ''), 1)] });
      return [{ k: 'create', path: fp, at }];
    }
    case 'websearch': return [{ k: 'web', url: str(a.query), info: 'Websuche', at }];
    case 'webfetch': return [{ k: 'web', url: str(a.url), at }];
    case 'subagent': case 'task': return [{ k: 'say', text: 'Unteraufgabe: ' + (str(a.description) || str(a.prompt).slice(0, 120)), at }];
    default: return [];
  }
}

export function parseOpencode(rows: Row[], cwd?: string): Parsed {
  interface Work { prompt: string; texts: string[]; at: number; startAt: number; steps: Step[]; patches: FileDiff[]; done: boolean }
  const rounds: Work[] = [];
  let cur: Work | null = null;
  for (const r of rows) {
    let d: { text?: string; time?: { created?: number; completed?: number }; content?: Part[] };
    try { d = JSON.parse(r.data); } catch { continue; }
    const at = d.time?.created || 0;
    if (r.type === 'user') {
      const t = str(d.text).trim();
      if (!t) continue;
      cur = { prompt: t.slice(0, 4000), texts: [], at: 0, startAt: at, steps: [], patches: [], done: false };
      rounds.push(cur); continue;
    }
    if (!cur) continue;
    if (r.type === 'idle') { cur.done = true; continue; }
    if (r.type !== 'assistant') continue;
    cur.done = !!d.time?.completed;
    for (const p of d.content || []) {
      const pat = p.time?.created || at;
      if (p.type === 'text' && p.text && p.text.trim()) { cur.texts.push(p.text.trim()); cur.at = d.time?.completed || pat; }
      else if (p.type === 'tool') {
        // text before a tool call is commentary
        if (cur.texts.length) { const last = cur.texts[cur.texts.length - 1]; if (cur.steps.length < MAX_STEPS) cur.steps.push({ k: 'say', text: last.slice(0, 600), at: pat }); }
        for (const s of toolSteps(p, pat, cur.patches)) if (cur.steps.length < MAX_STEPS) cur.steps.push(s);
        cur.texts = [];
      }
    }
  }
  const out: Round[] = [];
  let open = false;
  rounds.forEach((r, i) => {
    const isLast = i === rounds.length - 1;
    if (isLast && !r.done) open = true;
    const md = r.texts.join('\n\n');
    if (!md || (isLast && !r.done)) return;
    out.push({ prompt: r.prompt, md: md.length > MAX_ANSWER_CHARS ? md.slice(0, MAX_ANSWER_CHARS) + '\n\n… (gekürzt)' : md, at: r.at, startAt: r.startAt, steps: r.steps, patches: r.patches });
  });
  return { rounds: out.slice(-MAX_ANSWERS), open, cwd };
}

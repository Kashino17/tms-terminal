/**
 * Gemini CLI: ~/.gemini/tmp/<project>/chats/session-*.json — one JSON per session.
 * <project> is the short name from ~/.gemini/projects.json (newer CLIs) or the
 * SHA-256 of the project path (older ones).
 *
 * Shape verified against real logs (gemini-cli 0.2x–0.6x):
 *   {messages:[{type:'user', content, timestamp} | {type:'gemini', content, toolCalls:[{name,args,result,status,timestamp}]}]}
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { Parsed, Round, Step, FileDiff } from './types';
import { snippetHunk } from './diff';
import { MAX_ANSWERS, MAX_ANSWER_CHARS, MAX_STEPS, tailOut } from './transcript';

export function geminiHome(): string { return path.join(os.homedir(), '.gemini'); }

/** The chats folder of the project in `cwd` (cwd unknown: none). */
function chatDirs(cwd: string | null, home: string): string[] {
  const tmp = path.join(home, 'tmp');
  const out: string[] = [];
  if (cwd) {
    try {
      const map = (JSON.parse(fs.readFileSync(path.join(home, 'projects.json'), 'utf8')) as { projects?: Record<string, string> }).projects || {};
      for (const [p, short] of Object.entries(map)) if (path.resolve(p) === path.resolve(cwd)) out.push(path.join(tmp, short, 'chats'));
    } catch { /* older CLI */ }
    out.push(path.join(tmp, crypto.createHash('sha256').update(cwd).digest('hex'), 'chats'));
  }
  return out;
}

export function findGeminiLog(cwd: string | null, home = geminiHome()): string | null {
  let best: { f: string; t: number } | null = null;
  const dirs = chatDirs(cwd, home);
  if (!dirs.length) {
    // no folder known: the newest chat of any project
    try { for (const d of fs.readdirSync(path.join(home, 'tmp'))) dirs.push(path.join(home, 'tmp', d, 'chats')); } catch { return null; }
  }
  for (const d of dirs) {
    let names: string[] = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (!/^session-.*\.json$/.test(n)) continue;
      const f = path.join(d, n);
      try { const t = fs.statSync(f).mtimeMs; if (!best || t > best.t) best = { f, t }; } catch { /* gone */ }
    }
  }
  return best ? best.f : null;
}

interface Call { name?: string; args?: Record<string, unknown>; result?: unknown; status?: string; timestamp?: string; resultDisplay?: unknown }
interface Msg { type?: string; content?: unknown; timestamp?: string; toolCalls?: Call[] }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
function text(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b === 'object' ? str((b as { text?: unknown }).text) : str(b))).join('');
  return '';
}
function output(r: unknown): string {
  if (!Array.isArray(r)) return str(r);
  return r.map((x) => {
    const resp = (x as { functionResponse?: { response?: { output?: unknown; error?: unknown } } })?.functionResponse?.response;
    return resp ? str(resp.output) || str(resp.error) : '';
  }).join('\n');
}

function stepsOf(c: Call, at: number, patches: FileDiff[]): Step[] {
  const a = c.args || {};
  const fp = str(a.file_path) || str(a.absolute_path) || str(a.path);
  switch (c.name) {
    case 'read_file': return [{ k: 'read', path: fp, at }];
    case 'read_many_files': return (Array.isArray(a.paths) ? a.paths : []).slice(0, 20).map((p) => ({ k: 'read' as const, path: String(p), at }));
    case 'list_directory': return [{ k: 'read', path: str(a.dir_path) || fp, info: 'Ordner', at }];
    case 'glob': return [{ k: 'search', q: str(a.pattern), at }];
    case 'search_file_content': case 'grep': case 'grep_search': return [{ k: 'search', q: str(a.pattern), at }];
    case 'run_shell_command': {
      const out = output(c.result);
      const code = /Exit Code: (-?\d+)/.exec(out);
      return [{ k: 'run', cmd: str(a.command), exit: code ? Number(code[1]) : (c.status === 'error' ? 1 : 0), out: tailOut(out.replace(/^Command: [\s\S]*?\nOutput: /, '')), at }];
    }
    case 'replace': case 'edit': {
      if (c.status === 'error') return [];
      patches.push({ path: fp, status: 'M', hunks: [snippetHunk(str(a.old_string), str(a.new_string))] });
      return [{ k: 'edit', path: fp, at }];
    }
    case 'write_file': {
      if (c.status === 'error') return [];
      const created = /creat/i.test(output(c.result));
      patches.push({ path: fp, status: created ? 'A' : 'M', hunks: [snippetHunk('', str(a.content).replace(/\n$/, ''), 1)] });
      return [{ k: created ? 'create' : 'edit', path: fp, at }];
    }
    case 'google_web_search': return [{ k: 'web', url: str(a.query), info: 'Websuche', at }];
    case 'web_fetch': return [{ k: 'web', url: str(a.url) || str(a.prompt).slice(0, 160), at }];
    case 'codebase_investigator': return [{ k: 'say', text: 'Unteraufgabe: ' + str(a.objective).slice(0, 160), at }];
    default: return [];
  }
}

export function parseGemini(json: string): Parsed {
  let doc: { messages?: Msg[] };
  try { doc = JSON.parse(json); } catch { return { rounds: [], open: false }; }
  const msgs = Array.isArray(doc.messages) ? doc.messages : [];
  interface Work { prompt: string; texts: string[]; at: number; startAt: number; steps: Step[]; patches: FileDiff[]; lastHadTools: boolean }
  const rounds: Work[] = [];
  let cur: Work | null = null;
  for (const m of msgs) {
    const at = m.timestamp ? Date.parse(m.timestamp) || 0 : 0;
    if (m.type === 'user') {
      const t = text(m.content).trim();
      if (!t || t.startsWith('/')) continue; // slash commands are not instructions
      cur = { prompt: t.slice(0, 4000), texts: [], at: 0, startAt: at, steps: [], patches: [], lastHadTools: false };
      rounds.push(cur); continue;
    }
    if (m.type !== 'gemini' || !cur) continue;
    const t = text(m.content).trim();
    if (t) { cur.texts.push(t); cur.at = at; }
    const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
    if (t && calls.length && cur.steps.length < MAX_STEPS) cur.steps.push({ k: 'say', text: t.slice(0, 600), at });
    for (const c of calls) {
      const cat = c.timestamp ? Date.parse(c.timestamp) || at : at;
      for (const s of stepsOf(c, cat, cur.patches)) if (cur.steps.length < MAX_STEPS) cur.steps.push(s);
    }
    cur.lastHadTools = calls.length > 0;
  }
  const out: Round[] = [];
  let open = false;
  rounds.forEach((r, i) => {
    const isLast = i === rounds.length - 1;
    if (isLast && (r.lastHadTools || !r.texts.length)) { open = true; if (!r.texts.length) return; }
    const md = r.texts[r.texts.length - 1] || '';
    if (!md) return;
    // the answer is not repeated as a step
    const steps = r.steps.filter((s) => !(s.k === 'say' && s.text === md.slice(0, 600)));
    out.push({ prompt: r.prompt, md: md.length > MAX_ANSWER_CHARS ? md.slice(0, MAX_ANSWER_CHARS) + '\n\n… (gekürzt)' : md, at: r.at, startAt: r.startAt, steps, patches: r.patches });
  });
  return { rounds: out.slice(-MAX_ANSWERS), open };
}

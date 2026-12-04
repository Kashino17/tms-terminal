/**
 * Reads Claude Code's own conversation log (JSONL) and returns what the reader
 * in the app shows: the finished answers, each with the instruction that led
 * to it, every step taken on the way (read, searched, ran, edited …) and the
 * patches Claude recorded for its edits.
 *
 * Why the log and not the terminal picture: on the phone a terminal is ~45
 * columns wide — tables arrive chopped up, long paragraphs wrapped mid-word.
 * The log has the answer exactly as written (Markdown).
 *
 * Line shapes verified against real logs (Claude Code 2.1.3xx):
 *   {type:'user', message:{content:'text' | [{type:'text'}|{type:'tool_result', tool_use_id, is_error}]}, toolUseResult?, isMeta?}
 *   {type:'assistant', message:{stop_reason:'tool_use'|'end_turn', content:[{type:'text'|'thinking'|'tool_use'}]}}
 *   toolUseResult carries structuredPatch for Edit/Write, stdout/stderr for Bash.
 *   isSidechain:true marks sub-agent traffic. Everything else is bookkeeping.
 */
import type { Round, Step, FileDiff, Parsed } from './types';
import { snippetHunk } from './diff';

export interface Answer {
  /** What the user typed for this round; '' when the round was not started by typing. */
  prompt: string;
  /** The answer as Markdown. */
  md: string;
  /** When the answer was written (ms since epoch), 0 if unknown. */
  at: number;
}
export interface ParsedTranscript {
  answers: Answer[];
  /** A round is running right now: its answer does not exist yet. */
  open: boolean;
}

export const MAX_ANSWERS = 12;
export const MAX_ANSWER_CHARS = 60_000;
export const MAX_STEPS = 300;
export const MAX_OUT_CHARS = 4_000;
const MAX_PROMPT_CHARS = 4_000;

interface Work {
  prompt: string; finals: string[]; lastText: string; at: number; startAt: number; ended: boolean;
  steps: Step[]; patches: FileDiff[]; pending: Map<string, { step: Step; at: number; input: Record<string, unknown> }>;
}

function textOf(content: unknown): { text: string; hasToolResult: boolean } {
  if (typeof content === 'string') return { text: content, hasToolResult: false };
  if (!Array.isArray(content)) return { text: '', hasToolResult: false };
  const parts: string[] = [];
  let hasToolResult = false;
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    const block = b as { type?: string; text?: unknown };
    if (block.type === 'tool_result') hasToolResult = true;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return { text: parts.join('\n\n'), hasToolResult };
}

/** '' unless a person typed it: no slash-command echoes, no injected notices. */
function typedPrompt(raw: string): string {
  const t = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!t || t.startsWith('<')) return '';
  return t.length > MAX_PROMPT_CHARS ? t.slice(0, MAX_PROMPT_CHARS) + ' …' : t;
}

/** Slash commands and their output: they do not start a round at all. */
const LOCAL_COMMAND = /^\s*<(command-name|command-message|local-command-stdout|local-command-stderr|local-command-caveat)\b/;

export const tailOut = (s: string): string => (s.length > MAX_OUT_CHARS ? '…\n' + s.slice(-MAX_OUT_CHARS) : s);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function resultText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n');
}

/** A tool call → the step the app shows (null = not worth a line). */
function stepOf(name: string, input: Record<string, unknown>, at: number): Step | null {
  switch (name) {
    case 'Read': return { k: 'read', path: str(input.file_path), at };
    case 'NotebookRead': return { k: 'read', path: str(input.notebook_path), at };
    case 'Grep': return { k: 'search', q: str(input.pattern), at };
    case 'Glob': return { k: 'search', q: str(input.pattern), at };
    case 'LS': return { k: 'read', path: str(input.path), info: 'Ordner', at };
    case 'Bash': case 'PowerShell': return { k: 'run', cmd: str(input.command), exit: null, out: '', at };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { k: 'edit', path: str(input.file_path) || str(input.notebook_path), at };
    case 'Write': return { k: 'edit', path: str(input.file_path), at };
    case 'WebFetch': return { k: 'web', url: str(input.url), at };
    case 'WebSearch': return { k: 'web', url: str(input.query), info: 'Websuche', at };
    case 'Task': case 'Agent': return { k: 'say', text: 'Unteraufgabe: ' + (str(input.description) || str(input.prompt).slice(0, 120)), at };
    case 'TodoWrite': case 'ToolSearch': case 'TaskStop': case 'Monitor': return null;
    default: return null;
  }
}

/** Claude's own record of an edit → a file patch. */
function patchOf(step: Step, tur: Record<string, unknown> | undefined, input: Record<string, unknown>): FileDiff | null {
  if (step.k !== 'edit' && step.k !== 'create') return null;
  const path = step.path;
  const sp = tur && Array.isArray(tur.structuredPatch) ? tur.structuredPatch as Array<{ oldStart?: number; newStart?: number; lines?: string[] }> : null;
  const created = tur && tur.type === 'create';
  if (created) step.k = 'create';
  if (sp && sp.length) {
    const hunks = sp.map((h) => ({ old: Number(h.oldStart) || 0, neu: Number(h.newStart) || 0, gap: 0, lines: (h.lines || []).filter((l) => /^[ +-]/.test(l)) }));
    return { path, status: created ? 'A' : 'M', hunks };
  }
  if (created || (!tur && typeof input.content === 'string')) {
    const content = str(tur?.content) || str(input.content);
    return { path, status: 'A', hunks: [snippetHunk('', content.replace(/\n$/, ''), 1)] };
  }
  if (typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    return { path, status: 'M', hunks: [snippetHunk(input.old_string, input.new_string)] };
  }
  return null;
}

export function parseClaude(jsonl: string): Parsed {
  const rounds: Work[] = [];
  let cur: Work | null = null;
  let cwd: string | undefined;
  const fresh = (prompt: string, at: number): Work => ({ prompt, finals: [], lastText: '', at: 0, startAt: at, ended: false, steps: [], patches: [], pending: new Map() });

  for (const line of jsonl.split('\n')) {
    // Cheap pre-filter: logs carry megabytes of bookkeeping lines.
    const isUser = line.includes('"type":"user"');
    if (!isUser && !line.includes('"type":"assistant"')) continue;
    let o: { type?: string; isSidechain?: boolean; isMeta?: boolean; timestamp?: string; cwd?: string; toolUseResult?: unknown; message?: { stop_reason?: string; content?: unknown } };
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain || !o.message) continue;
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    const at = o.timestamp ? Date.parse(o.timestamp) || 0 : 0;

    if (o.type === 'user') {
      const { text, hasToolResult } = textOf(o.message.content);
      if (hasToolResult) {
        // A tool answering — the round goes on; the result completes its step.
        if (cur && Array.isArray(o.message.content)) {
          const tur = o.toolUseResult && typeof o.toolUseResult === 'object' ? o.toolUseResult as Record<string, unknown> : undefined;
          for (const b of o.message.content as Array<{ type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }>) {
            if (b?.type !== 'tool_result' || !b.tool_use_id) continue;
            const p = cur.pending.get(b.tool_use_id); if (!p) continue;
            cur.pending.delete(b.tool_use_id);
            const s = p.step;
            if (s.k === 'run') {
              const out = tur && (typeof tur.stdout === 'string' || typeof tur.stderr === 'string')
                ? [str(tur.stdout), str(tur.stderr)].filter(Boolean).join('\n') : resultText(b.content);
              const code = /^Exit code (\d+)/m.exec(resultText(b.content));
              s.exit = code ? Number(code[1]) : (b.is_error ? 1 : 0);
              s.out = tailOut(out);
              if (at && p.at) s.ms = Math.max(0, at - p.at);
            } else if (s.k === 'read' && tur && typeof tur.file === 'object' && tur.file) {
              const n = Number((tur.file as { numLines?: unknown; totalLines?: unknown }).totalLines ?? (tur.file as { numLines?: unknown }).numLines);
              if (n) s.info = n + ' Zeilen';
            } else if (s.k === 'search' && tur) {
              const files = Number(tur.numFiles); const hits = Number(tur.numLines ?? tur.numMatches);
              if (hits) s.info = hits + ' Treffer'; else if (files) s.info = files + (files === 1 ? ' Datei' : ' Dateien'); else if (tur.numFiles === 0) s.info = 'keine Treffer';
            } else if ((s.k === 'edit' || s.k === 'create') && !b.is_error) {
              const patch = patchOf(s, tur, p.input);
              if (patch) cur.patches.push(patch);
            }
          }
        }
        continue;
      }
      if (LOCAL_COMMAND.test(text)) continue;
      cur = fresh(o.isMeta ? '' : typedPrompt(text), at);
      rounds.push(cur);
      continue;
    }

    if (o.type === 'assistant') {
      const { text } = textOf(o.message.content);
      if (!cur) { cur = fresh('', at); rounds.push(cur); }
      if (o.message.stop_reason === 'end_turn') cur.ended = true; // also on a thinking-only line
      if (Array.isArray(o.message.content)) {
        for (const b of o.message.content as Array<{ type?: string; id?: string; name?: string; input?: Record<string, unknown> }>) {
          if (b?.type !== 'tool_use' || !b.name || cur.steps.length >= MAX_STEPS) continue;
          const s = stepOf(b.name, b.input || {}, at);
          if (!s) continue;
          cur.steps.push(s);
          if (b.id) cur.pending.set(b.id, { step: s, at, input: b.input || {} });
        }
      }
      if (!text.trim()) continue;
      if (o.message.stop_reason === 'end_turn') { cur.finals.push(text.trim()); cur.at = at; }
      else {
        cur.lastText = text.trim(); if (!cur.finals.length) cur.at = at;
        if (cur.steps.length < MAX_STEPS) cur.steps.push({ k: 'say', text: text.trim().slice(0, 600), at });
      }
    }
  }

  const out: Round[] = [];
  let open = false;
  rounds.forEach((r, i) => {
    const isLast = i === rounds.length - 1;
    const base = { prompt: r.prompt, startAt: r.startAt, steps: r.steps, patches: r.patches };
    if (r.finals.length) { out.push({ ...base, md: r.finals.join('\n\n'), at: r.at }); return; }
    if (isLast) { open = !r.ended; return; } // still running: no answer yet
    // Interrupted and followed by a new instruction: what was said last counts.
    if (r.lastText) out.push({ ...base, md: r.lastText, at: r.at });
  });

  const tail = out.slice(-MAX_ANSWERS).map((a) => (a.md.length > MAX_ANSWER_CHARS
    ? { ...a, md: a.md.slice(0, MAX_ANSWER_CHARS) + '\n\n… (gekürzt)' }
    : a));
  return { rounds: tail, open, cwd };
}

/** The answers alone (the reader's first version; kept for its tests). */
export function parseAnswers(jsonl: string): ParsedTranscript {
  const p = parseClaude(jsonl);
  return { answers: p.rounds.map((r) => ({ prompt: r.prompt, md: r.md, at: r.at })), open: p.open };
}

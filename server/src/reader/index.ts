/**
 * The reader's entry point: the last rounds of the AI session in a terminal —
 * answer, steps and changed files — whichever CLI runs there.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { parseClaude } from './transcript';
import { listProcesses, findTranscript, readTail, claudeConfigDir, type NoTranscript } from './locate';
import { listProcessesWithArgs, detectCli } from './cli';
import { parseCodex, findCodexLog } from './codex';
import { parseGemini, findGeminiLog } from './gemini';
import { parseOpencode, readOpencode } from './opencode';
import { snapshots } from './snapshots';
import { ReaderWatch } from './watch';
import { mergePatches, relPath } from './diff';
import { readProcessCwd } from '../terminal/cwd.utils';
import type { CliKind, Parsed, Round, Changes, FileDiff, Step } from './types';

export type { CliKind } from './types';
export { ReaderWatch } from './watch';

export interface ReaderResult {
  answers: Round[];
  open: boolean;
  reason?: NoTranscript | 'error';
  cli?: CliKind;
  /** Everything changed since the first of these rounds. */
  session?: Changes;
  /** Why changes come from the CLI's own record instead of snapshots. */
  snapshot?: string;
  /** The project folder (paths in steps and changes are relative to it). */
  root?: string;
}

/** Paths outside the project: the home folder as ~ (shorter, and what the explorer uses). */
const HOME = os.homedir();
const tilde = (p: string): string => (p === HOME ? '~' : p.startsWith(HOME + path.sep) ? '~' + p.slice(HOME.length).replace(/\\/g, '/') : p);

/** Enough for the last dozen answers even in very long sessions. */
const TAIL_BYTES = 8 * 1024 * 1024;
const FRESH_WAIT_MS = 4000;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Terminal → what was read there last: still readable after the CLI was quit. */
const last = new Map<string, { kind: CliKind; file?: string; cwd?: string }>();
/** Terminal → project root of its last read (for whole-file requests). */
const roots = new Map<string, string>();

let watch: ReaderWatch | null = null;
export function useWatch(w: ReaderWatch): void { watch = w; }
/** The watch that knows which terminals run which AI tool (null before startup). */
export function currentReaderWatch(): ReaderWatch | null { return watch; }

async function parseFor(kind: CliKind, sessionId: string, shellPid: number, cliCwd: string | null, live: boolean): Promise<{ parsed: Parsed; file?: string } | { reason: NoTranscript | 'error' }> {
  const prev = last.get(sessionId);
  switch (kind) {
    case 'claude': {
      let file: string | undefined;
      const found = findTranscript(shellPid, await listProcesses(), claudeConfigDir());
      if ('file' in found) file = found.file;
      else if (found.reason === 'no-claude' && prev?.kind === 'claude') file = prev.file;
      else return { reason: found.reason };
      if (!file) return { reason: 'no-claude' };
      return { parsed: parseClaude(readTail(file, TAIL_BYTES)), file };
    }
    case 'codex': {
      const file = (live ? findCodexLog(cliCwd) : null) || (prev?.kind === 'codex' ? prev.file : undefined) || null;
      if (!file) return { reason: 'empty' };
      return { parsed: parseCodex(readTail(file, TAIL_BYTES)), file };
    }
    case 'gemini': {
      const file = (live ? findGeminiLog(cliCwd) : null) || (prev?.kind === 'gemini' ? prev.file : undefined) || null;
      if (!file) return { reason: 'empty' };
      if (fs.statSync(file).size > 64 * 1024 * 1024) return { reason: 'error' };
      return { parsed: { ...parseGemini(fs.readFileSync(file, 'utf8')), cwd: cliCwd || prev?.cwd }, file };
    }
    case 'opencode': {
      const got = readOpencode(cliCwd || prev?.cwd || null);
      if (!got) return { reason: 'no-transcript' };
      return { parsed: parseOpencode(got.rows, got.cwd) };
    }
  }
}

/** Step paths relative to the project. */
function relSteps(steps: Step[] | undefined, root?: string): Step[] {
  return (steps || []).map((s) => ('path' in s ? { ...s, path: tilde(relPath(s.path, root)) } : s));
}
function relFiles(files: FileDiff[] | undefined, root?: string): FileDiff[] {
  return mergePatches((files || []).map((f) => ({ ...f, path: tilde(relPath(f.path, root)) })));
}

/**
 * The CLI's own patches for iCloud ghosts (files the snapshots had to skip)
 * that the snapshot diff does not cover — so an edit to such a file still shows.
 */
function ghostPatches(patches: FileDiff[] | undefined, root: string, have: FileDiff[]): FileDiff[] {
  const seen = new Set(have.map((f) => f.path));
  return relFiles(patches, root).filter((f) => !seen.has(f.path) && snapshots.isGhost(root, f.path));
}

export async function readAnswers(sessionId: string, shellPid: number): Promise<ReaderResult> {
  try {
    const det = detectCli(await listProcessesWithArgs(), shellPid);
    const prev = last.get(sessionId);
    const kind = det?.kind || prev?.kind;
    if (!kind) return { answers: [], open: false, reason: 'no-claude' };
    const cliCwd = det ? await readProcessCwd(det.pid) : null;
    const got = await parseFor(kind, sessionId, shellPid, cliCwd, !!det);
    if ('reason' in got) return { answers: [], open: false, reason: got.reason, cli: kind };
    const { parsed } = got;

    // project folder: where the CLI works (process cwd, else its own log)
    const dir = cliCwd || parsed.cwd || prev?.cwd;
    last.set(sessionId, { kind, file: got.file, cwd: dir || undefined });
    const root = dir ? await snapshots.projectRoot(dir) : undefined;
    if (root) { roots.set(sessionId, root); watch?.setRoot(sessionId, root); }

    const rounds = parsed.rounds;
    const result: ReaderResult = { answers: [], open: parsed.open, cli: kind, root: root ? tilde(root) : undefined };
    // a fresh snapshot, but the reader never waits long for it
    const now = root ? await Promise.race([snapshots.snapshot(root), wait(FRESH_WAIT_MS).then(() => snapshots.latest(root))]) : null;
    if (root && !now) result.snapshot = snapshots.status(root) || 'busy';

    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      const out: Round = { prompt: r.prompt, md: r.md, at: r.at, startAt: r.startAt, steps: relSteps(r.steps, root) };
      const start = r.startAt || r.at;
      const next = rounds[i + 1];
      const end = next ? (next.startAt || next.at) : Infinity;
      const a = root && start ? snapshots.before(root, start) : null;
      const b = root ? (end === Infinity ? now : snapshots.before(root, end)) : null;
      if (root && a && b) {
        const files = await snapshots.diff(root, a.tree, b.tree);
        out.changes = { source: 'snapshot', ref: a.tree + '..' + b.tree, files: files.concat(ghostPatches(r.patches, root, files)) };
      } else {
        out.changes = { source: 'cli', files: relFiles(r.patches, root) };
      }
      result.answers.push(out);
    }
    if (rounds.length) {
      const first = rounds[0].startAt || rounds[0].at;
      const a = root && first ? snapshots.before(root, first) : null;
      if (root && a && now) {
        const files = await snapshots.diff(root, a.tree, now.tree);
        result.session = { source: 'snapshot', ref: a.tree + '..' + now.tree, files: files.concat(ghostPatches(rounds.flatMap((r) => r.patches || []), root, files)) };
      }
      else result.session = { source: 'cli', files: relFiles(rounds.flatMap((r) => r.patches || []), root) };
    }
    if (!result.answers.length && !result.open) result.reason = 'empty';
    return result;
  } catch {
    return { answers: [], open: false, reason: 'error' };
  }
}

const REF = /^[0-9a-f]{40,64}\.\.[0-9a-f]{40,64}$/;

/** One whole file of a diff the reader showed (all lines, for "Ganze Datei"). */
export async function readWholeFile(sessionId: string, ref: string, file: string): Promise<FileDiff | null> {
  const root = roots.get(sessionId);
  if (!root || !REF.test(ref) || !file || file.includes('\0') || path.isAbsolute(file) || file.startsWith('-')) return null;
  const [a, b] = ref.split('..');
  const files = await snapshots.diff(root, a, b, file, true);
  return files[0] || null;
}

export function forgetReader(sessionId: string): void { last.delete(sessionId); roots.delete(sessionId); watch?.forget(sessionId); }

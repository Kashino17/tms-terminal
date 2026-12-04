/**
 * Diff helpers: read `git diff` output into files and hunks, and build a
 * small patch from an old/new pair (what CLIs record for an edit).
 */
import type { FileDiff, Hunk } from './types';

export const MAX_FILES = 150;
export const MAX_LINES_PER_FILE = 1200;
const MAX_LINE_CHARS = 2000;

const clip = (l: string): string => (l.length > MAX_LINE_CHARS ? l.slice(0, MAX_LINE_CHARS) + ' …' : l);

/** Strip git's a/ b/ prefixes and C-style quoting. */
function cleanPath(p: string): string {
  let s = p.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    s = s.slice(1, -1).replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))).replace(/\\(.)/g, '$1');
    // octal escapes are UTF-8 bytes
    try { s = Buffer.from(s, 'latin1').toString('utf8'); } catch { /* keep */ }
  }
  return s.replace(/^[ab]\//, '');
}

/** Parse unified diff text (`git diff -M`) into files. */
export function parseUnified(text: string, limitLines = MAX_LINES_PER_FILE): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | null = null;
  let h: Hunk | null = null;
  let prevOldEnd = 0;
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (files.length >= MAX_FILES) break;
      const m = line.match(/^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/);
      f = { path: m ? cleanPath(m[2]) : line.slice(11), status: 'M', hunks: [] };
      files.push(f); h = null; prevOldEnd = 0; count = 0;
      continue;
    }
    if (!f) continue;
    if (line.startsWith('new file mode')) { f.status = 'A'; continue; }
    if (line.startsWith('deleted file mode')) { f.status = 'D'; continue; }
    if (line.startsWith('rename from ')) { f.from = cleanPath(line.slice(12)); continue; }
    if (line.startsWith('rename to ')) { f.path = cleanPath(line.slice(10)); continue; }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) { f.binary = true; continue; }
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') || line.startsWith('similarity ') || line.startsWith('old mode') || line.startsWith('new mode')) continue;
    const hm = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hm) {
      const old = Number(hm[1]); const oldLen = hm[2] === undefined ? 1 : Number(hm[2]);
      const neu = Number(hm[3]);
      const start = oldLen === 0 ? old + 1 : old;
      h = { old: oldLen === 0 && old === 0 ? 0 : start, neu, gap: Math.max(0, start - prevOldEnd - 1), lines: [] };
      if (f.status !== 'M') h.gap = 0;
      prevOldEnd = old + oldLen - (oldLen === 0 ? 0 : 1);
      f.hunks.push(h);
      continue;
    }
    if (!h) continue;
    const c = line[0];
    if (c === ' ' || c === '-' || c === '+') {
      if (count >= limitLines) { f.cut = true; continue; }
      h.lines.push(clip(line)); count++;
    }
    // "\ No newline at end of file" and blanks are skipped
  }
  return files.filter((x) => x.binary || x.hunks.length || x.status !== 'M' || x.from);
}

/** +/− counts of a file. */
export function countLines(f: FileDiff): { add: number; del: number } {
  let add = 0, del = 0;
  for (const h of f.hunks) for (const l of h.lines) { if (l[0] === '+') add++; else if (l[0] === '-') del++; }
  return { add, del };
}

/**
 * A patch from an old/new snippet pair: shared lines at both ends stay as
 * context (at most 3), the middle becomes − then +. Enough for the edit steps
 * a CLI records; real file diffs come from snapshots.
 */
export function snippetHunk(oldText: string, newText: string, startLine = 0): Hunk {
  const a = oldText === '' ? [] : oldText.split('\n');
  const b = newText === '' ? [] : newText.split('\n');
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const pre = a.slice(Math.max(0, p - 3), p);
  const post = a.slice(a.length - s, a.length - s + 3);
  const lines = [
    ...pre.map((l) => ' ' + l),
    ...a.slice(p, a.length - s).map((l) => '-' + l),
    ...b.slice(p, b.length - s).map((l) => '+' + l),
    ...post.map((l) => ' ' + l),
  ].slice(0, MAX_LINES_PER_FILE).map(clip);
  const first = startLine > 0 ? startLine + (p - pre.length) : 0;
  return { old: a.length ? first : 0, neu: b.length ? first : 0, gap: 0, lines };
}

/** Merge per-step patches of one round into one entry per file. */
export function mergePatches(list: FileDiff[]): FileDiff[] {
  const byPath = new Map<string, FileDiff>();
  for (const f of list) {
    const e = byPath.get(f.path);
    if (!e) { byPath.set(f.path, { ...f, hunks: [...f.hunks] }); continue; }
    e.hunks.push(...f.hunks);
    if (f.status === 'D') e.status = 'D';
    else if (e.status === 'D') e.status = 'M';
  }
  return [...byPath.values()].slice(0, MAX_FILES);
}

/** Make a path relative to the project root when it lies inside it. */
export function relPath(p: string, root?: string): string {
  let s = p.replace(/^file:\/\//, '');
  if (root) {
    const r = root.endsWith('/') || root.endsWith('\\') ? root : root + (root.includes('\\') && !root.includes('/') ? '\\' : '/');
    if (s.startsWith(r)) s = s.slice(r.length);
  }
  return s.replace(/\\/g, '/');
}

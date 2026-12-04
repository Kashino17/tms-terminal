/**
 * Pure helpers for the watch channel (Galaxy Watch). No sockets, no PTYs —
 * everything here is unit-tested in watch.core.test.ts.
 *
 * The watch never sees PTY bytes. It sees the RENDERED screen from the mirror
 * (what a human would see), cut to what fits on a 210 dp round display.
 */
import type { ScreenView } from '../terminal/emulator.mirror';
import { classifyScreen, promptFingerprint, type PromptClass } from '../notifications/prompt.classifier';

/** How many screen rows the watch gets at most (it scrolls within them). */
export const WATCH_ROWS = 80;

export interface WatchPrompt {
  /** Fingerprint of exactly this question — the watch sends it back with its answer. */
  fp: string;
  kind: 'permission' | 'confirm' | 'question' | 'sudo';
  question: string;
  options: { n: number | null; text: string; selected: boolean }[];
}

export interface WatchScreen {
  rows: string[];
  /** The same text re-flowed for the watch ("Fluss"): Claude's own wraps undone. */
  lines: string[];
  cols: number;
  prompt: WatchPrompt | null;
}

export function promptOf(cls: PromptClass): WatchPrompt | null {
  if (cls.kind === 'none') return null;
  return {
    fp: promptFingerprint(cls),
    kind: cls.kind,
    question: cls.question,
    options: cls.options.map((o) => ({ n: o.n, text: o.text, selected: o.selected })),
  };
}

/** The screen as the watch gets it: trailing blank rows gone, only the last WATCH_ROWS. */
export function watchScreen(screen: ScreenView): WatchScreen {
  const rows = screen.rows.slice();
  while (rows.length && rows[rows.length - 1].trim() === '') rows.pop();
  const tail = rows.slice(-WATCH_ROWS);
  return {
    rows: tail,
    lines: flowLines(tail, screen.cols),
    cols: screen.cols,
    prompt: promptOf(classifyScreen(screen)),
  };
}

export type AnswerCheck =
  | { ok: true; keys: string }
  | { ok: false; reason: 'gone' | 'changed' | 'bad-option' };

/**
 * The stale-prompt guard. The watch answers a question it saw a moment ago;
 * meanwhile someone may have answered at the Mac and a DIFFERENT question may
 * be open. A digit typed into that one would approve something nobody saw.
 * So: type only if exactly this question (same fingerprint) is still open.
 *
 * `index` is the 0-based option position the watch showed.
 */
export function checkAnswer(screen: ScreenView | null, fp: string, index: number): AnswerCheck {
  if (!screen) return { ok: false, reason: 'gone' };
  const cls = classifyScreen(screen);
  if (cls.kind === 'none') return { ok: false, reason: 'gone' };
  if (promptFingerprint(cls) !== fp) return { ok: false, reason: 'changed' };
  if (cls.kind === 'confirm') {
    // [y/N]-style line prompts: first option = yes, anything else = no.
    return { ok: true, keys: index === 0 ? 'y\r' : 'n\r' };
  }
  const opt = cls.options[index];
  if (!opt) return { ok: false, reason: 'bad-option' };
  // Numbered menus take the digit directly (Claude/Codex). Radio lists
  // (Gemini) have no numbers: walk the cursor from the selected row.
  if (opt.n !== null) return { ok: true, keys: String(opt.n) };
  const from = Math.max(0, cls.options.findIndex((o) => o.selected));
  const step = index - from;
  const arrow = step > 0 ? '\x1b[B' : '\x1b[A';
  return { ok: true, keys: arrow.repeat(Math.abs(step)) + '\r' };
}

/** Cheap change detector for screen pushes. */
export function screenHash(s: WatchScreen): string {
  const str = s.rows.join('\n') + '|' + (s.prompt?.fp ?? '') + '|' + (s.prompt?.options.findIndex((o) => o.selected) ?? -1);
  let h = 0;
  for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  return `${str.length}:${h}`;
}

/* ── Fluss: undo the CLI's own word wrapping ───────────────────────────────
 * Claude Code wraps prose itself at the terminal width and indents the
 * continuation ("⏺ Publish the Artifact again, or ask Claude to watch" /
 * "  it, to turn …"). On a watch that re-wraps again at ~28 chars the result
 * is ragged. A row is a continuation when its first word would NOT have fit
 * on the row above — the textbook test for a word-wrap break. */
const MARKER_RE = /^(?:[⏺●⎿❯›>✳✶✻✽✢·*+•⏵▸\-]|\d+[.)]|[│┃╭╰├└┌─━═])/u;
const DIVIDER_RE = /^\s*[─━═╌]{3,}\s*$/;
/** Claude wraps a few columns before the edge it filled elsewhere. */
const SLACK = 4;
/** A long token (link, path) that Claude cut mid-word at the very edge. */
const LONG_TOKEN_RE = /(?:https?:\/\/|~?\/|\.\/)\S*$/;
const EDGE_WINDOW = 12;

export function flowLines(rows: string[], cols: number): string[] {
  // Dividers span the full width; Claude's prose margin is narrower (42 of 50). Not evidence.
  const lens = rows.map((r) => (DIVIDER_RE.test(r) ? 0 : r.replace(/\s+$/, '').length));
  // The margin Claude wrapped at: the longest length that at least two nearby
  // rows (nearly) reach. One stray long row (a status line) is no evidence.
  const edgeAt = (r: number): number => {
    // Within this paragraph only: older answers may have been wrapped at another width.
    let lo = r, hi = r;
    while (lo > 0 && r - lo < EDGE_WINDOW && lens[lo - 1] > 0) lo--;
    while (hi < rows.length - 1 && hi - r < EDGE_WINDOW && lens[hi + 1] > 0) hi++;
    const win = lens.slice(lo, hi + 1).filter((l) => l > 0).sort((a, b) => b - a);
    for (const x of win) {
      if (win.filter((l) => l <= x && l >= x - 2).length >= 2) return Math.min(cols, x);
    }
    return cols;
  };
  const out: string[] = [];
  let prevRow = '';
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r].replace(/\s+$/, '');
    const ind = /^\s*/.exec(row)![0].length;
    const rest = row.slice(ind);
    const prev = prevRow;
    prevRow = row;
    if (r > 0 && rest && prev.trim() && !DIVIDER_RE.test(prev) && out.length && ind >= 1 && ind <= 8 && !MARKER_RE.test(rest)) {
      const firstWord = /^\S+/.exec(rest)![0];
      const edge = edgeAt(r - 1);
      // A margin far left of the width is no evidence of wrapping (short lines only).
      if (edge >= cols * 0.6 && prev.length + 1 + firstWord.length > edge - SLACK) {
        // Cut inside a link/path at the edge: glue without a space.
        const glue = prev.length >= edge - 1 && LONG_TOKEN_RE.test(prev) ? '' : ' ';
        out[out.length - 1] = out[out.length - 1] + glue + rest;
        continue;
      }
    }
    out.push(row);
  }
  return out;
}

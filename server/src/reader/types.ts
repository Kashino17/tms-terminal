/**
 * The reader's shapes, shared by every CLI adapter (Claude Code, Codex,
 * Gemini, OpenCode). Each adapter turns its tool's own log into rounds; the
 * app shows them the same way whichever tool wrote them.
 */
export type CliKind = 'claude' | 'codex' | 'gemini' | 'opencode';

/** One thing the AI did during a round. */
export type Step =
  | { k: 'say'; text: string; at?: number }
  | { k: 'read'; path: string; info?: string; at?: number }
  | { k: 'search'; q: string; info?: string; at?: number }
  | { k: 'web'; url: string; info?: string; at?: number }
  | { k: 'run'; cmd: string; exit: number | null; ms?: number; out: string; at?: number }
  | { k: 'edit' | 'create' | 'delete'; path: string; add?: number; del?: number; at?: number };

export interface Hunk {
  /** First line in the old / new file (1-based; 0 when that side is empty). */
  old: number;
  neu: number;
  /** Unchanged lines hidden before this hunk. */
  gap: number;
  /** Diff lines with their marker: ' ', '-' or '+'. */
  lines: string[];
}
export interface FileDiff {
  /** Path relative to the project root. */
  path: string;
  status: 'M' | 'A' | 'D';
  hunks: Hunk[];
  binary?: boolean;
  /** Lines were cut for size. */
  cut?: boolean;
  /** Old path of a renamed file. */
  from?: string;
}
/** Where a list of changed files came from. */
export type ChangeSource = 'snapshot' | 'cli';
export interface Changes {
  files: FileDiff[];
  source: ChangeSource;
  /** Server reference for loading a whole file of this diff ("<treeA>..<treeB>"); absent for 'cli'. */
  ref?: string;
}

export interface Round {
  /** What the user typed; '' when the round was not started by typing. */
  prompt: string;
  /** The answer as Markdown. */
  md: string;
  /** When the answer was written (ms since epoch), 0 if unknown. */
  at: number;
  /** When the round started (the prompt), 0 if unknown. */
  startAt?: number;
  steps?: Step[];
  /** Patches the CLI itself recorded for this round — the fallback when no snapshots exist. */
  patches?: FileDiff[];
  changes?: Changes;
}

export interface Parsed {
  rounds: Round[];
  /** A round is running right now: its answer does not exist yet. */
  open: boolean;
  /** The folder the CLI works in, when its log says so. */
  cwd?: string;
}

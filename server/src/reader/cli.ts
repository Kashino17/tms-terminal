/**
 * Which AI tool runs in a terminal: the terminal shell's descendants, matched
 * by their command line. Claude Code, Codex and OpenCode run as their own
 * binaries; Gemini CLI runs as `node …/gemini`, so the name alone is not enough.
 */
import { execFile } from 'node:child_process';
import { descendants, type Proc } from './locate';
import type { CliKind } from './types';

const PATTERNS: Array<[CliKind, RegExp]> = [
  ['claude', /(^|[/\\\s])claude(\.exe)?(\s|$)|[/\\]claude[/\\]versions[/\\]|@anthropic-ai[/\\]claude-code/i],
  ['codex', /(^|[/\\\s])codex(\.exe)?(\s|$)|@openai[/\\]codex/i],
  ['gemini', /(^|[/\\\s])gemini(\.js|\.exe|\.cmd)?(\s|$)|@google[/\\]gemini-cli/i],
  ['opencode', /(^|[/\\\s])opencode(\.exe)?(\s|$)|opencode-ai/i],
];

export function cliOfCommand(cmd: string): CliKind | null {
  for (const [kind, re] of PATTERNS) if (re.test(cmd)) return kind;
  return null;
}

/** The nearest AI tool below the terminal shell. */
export function detectCli(procs: Proc[], shellPid: number): { kind: CliKind; pid: number } | null {
  for (const p of descendants(procs, shellPid)) {
    const kind = cliOfCommand(p.name);
    if (kind) return { kind, pid: p.pid };
  }
  return null;
}

/** Processes with their whole command line (the name field holds it). */
export function listProcessesWithArgs(): Promise<Proc[]> {
  return new Promise((resolve) => {
    const parse = (out: string): Proc[] => {
      const procs: Proc[] = [];
      for (const line of out.split('\n')) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/);
        if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3] });
      }
      return procs;
    };
    const done = (err: Error | null, stdout: string): void => resolve(err ? [] : parse(stdout));
    if (process.platform === 'win32') {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine | ForEach-Object { $c = $_.CommandLine; if (-not $c) { $c = $_.Name }; "$($_.ProcessId) $($_.ParentProcessId) $($c -replace "`r|`n", " ")" }'],
      { windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 * 1024 }, done);
    } else {
      execFile('ps', ['-axww', '-o', 'pid=,ppid=,args='], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, done);
    }
  });
}

export const CLI_NAMES: Record<CliKind, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', opencode: 'OpenCode' };

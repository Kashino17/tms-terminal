import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClaude } from './transcript';
import { parseCodex } from './codex';
import { parseGemini } from './gemini';
import { parseOpencode } from './opencode';
import { cliOfCommand } from './cli';
import { parseUnified, relPath } from './diff';

const j = (o: unknown): string => JSON.stringify(o);

test('Claude: Schritte, Ausgabe, Exit-Code und Patch je Runde', () => {
  const log = [
    j({ type: 'user', timestamp: '2026-12-01T10:00:00Z', cwd: '/p', message: { content: 'Fix it' } }),
    j({ type: 'assistant', timestamp: '2026-12-01T10:00:01Z', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Ich schaue nach.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
    j({ type: 'user', timestamp: '2026-12-01T10:00:04Z', toolUseResult: { stdout: 'ok', stderr: '' }, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
    j({ type: 'assistant', timestamp: '2026-12-01T10:00:05Z', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/p/a.ts', old_string: 'x', new_string: 'y' } }] } }),
    j({ type: 'user', timestamp: '2026-12-01T10:00:06Z', toolUseResult: { filePath: '/p/a.ts', structuredPatch: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-x', '+y'] }] }, message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'done' }] } }),
    j({ type: 'assistant', timestamp: '2026-12-01T10:00:07Z', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fertig.' }] } }),
  ].join('\n');
  const p = parseClaude(log);
  assert.equal(p.cwd, '/p');
  assert.equal(p.rounds.length, 1);
  const r = p.rounds[0];
  assert.equal(r.md, 'Fertig.');
  assert.equal(r.startAt, Date.parse('2026-12-01T10:00:00Z'));
  assert.deepEqual(r.steps!.map((s) => s.k), ['run', 'say', 'edit']);
  const run = r.steps!.find((s) => s.k === 'run');
  assert.ok(run && run.k === 'run' && run.exit === 0 && run.out === 'ok' && run.ms === 3000);
  assert.deepEqual(r.patches, [{ path: '/p/a.ts', status: 'M', hunks: [{ old: 3, neu: 3, gap: 0, lines: ['-x', '+y'] }] }]);
});

test('Codex: Lesen/Suchen aus parsed_cmd, Befehl mit Dauer, Dateiänderung', () => {
  const ev = (at: string, payload: unknown): string => j({ type: 'event_msg', timestamp: at, payload });
  const log = [
    j({ type: 'session_meta', payload: { cwd: '/repo' } }),
    ev('2026-12-01T10:00:00Z', { type: 'task_started' }),
    ev('2026-12-01T10:00:00Z', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Mach' }] } }),
    ev('2026-12-01T10:00:01Z', { type: 'item_completed', item: { type: 'CommandExecution', command: ['zsh', '-lc', 'cat a.ts'], parsed_cmd: [{ type: 'read', cmd: 'cat a.ts', name: 'a.ts', path: 'a.ts' }], exit_code: 0 } }),
    ev('2026-12-01T10:00:02Z', { type: 'item_completed', item: { type: 'CommandExecution', command: ['zsh', '-lc', 'npm run build'], parsed_cmd: [{ type: 'unknown', cmd: 'npm run build' }], exit_code: 2, aggregated_output: 'error', duration: { secs: 1, nanos: 500_000_000 } } }),
    ev('2026-12-01T10:00:03Z', { type: 'item_completed', item: { type: 'FileChange', changes: { '/repo/a.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n' } } } }),
    ev('2026-12-01T10:00:04Z', { type: 'item_completed', item: { type: 'AgentMessage', phase: 'final_answer', content: [{ type: 'Text', text: 'Erledigt' }] } }),
    ev('2026-12-01T10:00:04Z', { type: 'task_complete', last_agent_message: 'Erledigt' }),
  ].join('\n');
  const p = parseCodex(log);
  assert.equal(p.cwd, '/repo');
  assert.equal(p.open, false);
  const r = p.rounds[0];
  assert.equal(r.prompt, 'Mach');
  assert.equal(r.md, 'Erledigt');
  assert.deepEqual(r.steps!.map((s) => s.k), ['read', 'run', 'edit']);
  const run = r.steps![1];
  assert.ok(run.k === 'run' && run.cmd === 'npm run build' && run.exit === 2 && run.ms === 1500);
  assert.deepEqual(r.patches![0].hunks, [{ old: 1, neu: 1, gap: 0, lines: ['-a', '+b'] }]);
});

test('Gemini: Werkzeugaufrufe werden Schritte, letzte Antwort ohne Werkzeuge zählt', () => {
  const doc = { messages: [
    { type: 'user', content: 'Ändere die Farbe', timestamp: '2026-12-01T10:00:00Z' },
    { type: 'gemini', content: 'Ich lese die Datei.', timestamp: '2026-12-01T10:00:01Z', toolCalls: [
      { name: 'read_file', args: { file_path: '/p/a.css' }, status: 'success' },
      { name: 'run_shell_command', args: { command: 'ls' }, status: 'success', result: [{ functionResponse: { response: { output: 'Command: ls\nOutput: a.css\nExit Code: 0' } } }] },
      { name: 'replace', args: { file_path: '/p/a.css', old_string: 'red', new_string: 'blue' }, status: 'success' },
    ] },
    { type: 'gemini', content: 'Farbe ist jetzt blau.', timestamp: '2026-12-01T10:00:05Z' },
  ] };
  const p = parseGemini(j(doc));
  assert.equal(p.open, false);
  const r = p.rounds[0];
  assert.equal(r.md, 'Farbe ist jetzt blau.');
  assert.deepEqual(r.steps!.map((s) => s.k), ['say', 'read', 'run', 'edit']);
  assert.ok(r.steps![2].k === 'run' && r.steps![2].out === 'a.css\nExit Code: 0');
  assert.equal(r.patches![0].path, '/p/a.css');
});

test('OpenCode: Werkzeug-Teile und Patch aus metadata.files', () => {
  const rows = [
    { type: 'user', data: j({ text: 'Los', time: { created: 1000 } }) },
    { type: 'assistant', data: j({ time: { created: 1001, completed: 1009 }, content: [
      { type: 'text', text: 'Ich baue.' },
      { type: 'tool', name: 'shell', state: { status: 'completed', input: { command: 'make' }, content: [{ type: 'text', text: 'built' }], metadata: { exit: 0 } } },
      { type: 'tool', name: 'edit', state: { status: 'completed', input: { path: '/p/m.c' }, metadata: { files: [{ file: '/p/m.c', status: 'modified', patch: 'Index: /p/m.c\n===\n--- /p/m.c\n+++ /p/m.c\n@@ -2,1 +2,1 @@\n-int a;\n+int b;\n' }] } } },
      { type: 'text', text: 'Fertig gebaut.' },
    ] }) },
  ];
  const p = parseOpencode(rows, '/p');
  const r = p.rounds[0];
  assert.equal(r.md, 'Fertig gebaut.');
  assert.deepEqual(r.steps!.map((s) => s.k), ['say', 'run', 'edit']);
  assert.deepEqual(r.patches![0].hunks[0].lines, ['-int a;', '+int b;']);
});

test('CLI-Erkennung aus der Befehlszeile', () => {
  assert.equal(cliOfCommand('/Users/x/.local/share/claude/versions/2.1.3/claude'), 'claude');
  assert.equal(cliOfCommand('claude --resume'), 'claude');
  assert.equal(cliOfCommand('/opt/homebrew/bin/codex'), 'codex');
  assert.equal(cliOfCommand('node /opt/homebrew/bin/gemini'), 'gemini');
  assert.equal(cliOfCommand('node /usr/lib/node_modules/@google/gemini-cli/dist/index.js'), 'gemini');
  assert.equal(cliOfCommand('/Users/x/.opencode/bin/opencode'), 'opencode');
  assert.equal(cliOfCommand('-zsh'), null);
  assert.equal(cliOfCommand('vim claude-notes.md'), null);
});

test('Unified-Diff: Neu, Gelöscht, Umbenannt und Abstand zwischen Hunks', () => {
  const files = parseUnified([
    'diff --git a/a.ts b/a.ts', 'index 1..2 100644', '--- a/a.ts', '+++ b/a.ts',
    '@@ -1,2 +1,2 @@', ' x', '-y', '+Y', '@@ -10,1 +10,1 @@', '-p', '+q',
    'diff --git a/n.md b/n.md', 'new file mode 100644', '--- /dev/null', '+++ b/n.md', '@@ -0,0 +1 @@', '+neu',
    'diff --git a/old.ts b/new.ts', 'similarity index 100%', 'rename from old.ts', 'rename to new.ts',
  ].join('\n'));
  assert.deepEqual(files.map((f) => [f.path, f.status]), [['a.ts', 'M'], ['n.md', 'A'], ['new.ts', 'M']]);
  assert.equal(files[0].hunks[1].gap, 7);
  assert.equal(relPath('/p/src/a.ts', '/p'), 'src/a.ts');
  assert.equal(relPath('/elsewhere/a.ts', '/p'), '/elsewhere/a.ts');
});

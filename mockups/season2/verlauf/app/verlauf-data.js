/* ════════════════════════════════════════════════════════════════════
   MOCKUP-Daten für „Verlauf & Änderungen“.
   In der App kommt das vom Server: Adapter je CLI (Claude Code, Codex,
   Gemini, OpenCode …) liefern Runden + Schritte, Schnappschüsse des
   Projektordners liefern die Änderungen je Runde.
   ════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const min = (m) => Date.now() - m * 60000;
  const S = (lines) => lines.split('\n');

  // ── Dateien (Diffs) ───────────────────────────────────────────────
  const parserTs = {
    path: 'src/parser.ts', status: 'M',
    hunks: [
      { old: 34, neu: 34, gap: 33, lines: S(
` export async function parseBoard(res: Response): Promise<Pin[]> {
-  const json = await res.json();
-  return json.pins.map(toPin);
+  if (res.status === 404) return [];
+  if (!res.ok) throw new FetchError(res.status, res.url);
+  const json = (await res.json()) as BoardPayload;
+  return (json.pins ?? []).map(toPin);
 }
 `) },
      { old: 58, neu: 61, gap: 17, lines: S(
` function toPin(raw: RawPin): Pin {
   return {
     id: raw.id,
-    title: raw.title,
+    title: raw.title?.trim() || 'Ohne Titel',
     image: raw.images?.orig?.url ?? null,
-    savedAt: new Date(raw.created_at),
+    savedAt: raw.created_at ? new Date(raw.created_at) : null,
   };
 }`) },
    ],
  };
  const fetchTs = {
    path: 'src/fetch.ts', status: 'M',
    hunks: [
      { old: 12, neu: 12, gap: 11, lines: S(
` const RETRIES = 3;
-const TIMEOUT_MS = 5000;
+const TIMEOUT_MS = 15_000; // Pinterest antwortet nachts langsam

 export async function fetchBoard(id: string) {
-  const res = await fetch(url(id));
+  const res = await fetch(url(id), { signal: AbortSignal.timeout(TIMEOUT_MS) });
   return parseBoard(res);
 }`) },
    ],
  };
  const errorsTs = {
    path: 'src/errors.ts', status: 'A',
    hunks: [
      { old: 0, neu: 1, gap: 0, lines: S(
`+/** Pinterest hat mit einem Fehlerstatus geantwortet. */
+export class FetchError extends Error {
+  constructor(readonly status: number, readonly url: string) {
+    super(\`Pinterest antwortete \${status} für \${url}\`);
+    this.name = 'FetchError';
+  }
+}`) },
    ],
  };
  const parserTest = {
    path: 'tests/parser.test.ts', status: 'M',
    hunks: [
      { old: 41, neu: 41, gap: 40, lines: S(
`   it('liefert ein leeres Array bei 404', async () => {
-    await expect(parseBoard(mockRes(404))).rejects.toThrow();
+    await expect(parseBoard(mockRes(404))).resolves.toEqual([]);
   });
+
+  it('wirft FetchError bei 500', async () => {
+    await expect(parseBoard(mockRes(500))).rejects.toBeInstanceOf(FetchError);
+  });`) },
    ],
  };
  const oldFixture = {
    path: 'tests/fixtures/board-old.json', status: 'D',
    hunks: [
      { old: 1, neu: 0, gap: 0, lines: S(
`-{
-  "pins": [
-    { "id": "1", "title": "Alt", "created_at": "2024-01-01" }
-  ]
-}`) },
    ],
  };
  const readme = {
    path: 'README.md', status: 'M',
    hunks: [
      { old: 18, neu: 18, gap: 17, lines: S(
` ## Tests

-npm test
+npm test            # alle Tests
+npm test -- parser  # nur der Parser`) },
    ],
  };

  const loggerTs = {
    path: 'src/logger.ts', status: 'M',
    hunks: [
      { old: 1, neu: 1, gap: 0, lines: S(
` import * as fs from 'node:fs';
+import { rotateIfNeeded } from './rotate';

 const LOG = path.join(home, '.tms-terminal/logs/server.log');

 export function log(line: string) {
+  rotateIfNeeded(LOG, 10 * 1024 * 1024);
   fs.appendFileSync(LOG, stamp() + ' ' + line + '\\n');
 }`) },
    ],
  };
  const rotateTs = {
    path: 'src/rotate.ts', status: 'A',
    hunks: [
      { old: 0, neu: 1, gap: 0, lines: S(
`+import * as fs from 'node:fs';
+
+/** Hält höchstens 5 alte Logs: server.log.1 … server.log.5 */
+export function rotateIfNeeded(file: string, maxBytes: number) {
+  let size = 0;
+  try { size = fs.statSync(file).size; } catch { return; }
+  if (size < maxBytes) return;
+  for (let i = 4; i >= 1; i--) {
+    try { fs.renameSync(\`\${file}.\${i}\`, \`\${file}.\${i + 1}\`); } catch {}
+  }
+  fs.renameSync(file, \`\${file}.1\`);
+}`) },
    ],
  };
  const pkgJson = {
    path: 'package.json', status: 'M',
    hunks: [
      { old: 6, neu: 6, gap: 5, lines: S(
`   "scripts": {
     "build": "tsc",
-    "test": "vitest run"
+    "test": "vitest run",
+    "test:rotate": "vitest run rotate"
   },`) },
    ],
  };
  const vercelJson = {
    path: 'vercel.json', status: 'M',
    hunks: [
      { old: 1, neu: 1, gap: 0, lines: S(
` {
-  "regions": ["iad1"],
+  "regions": ["fra1"],
   "functions": {
-    "api/**/*.ts": { "maxDuration": 10 }
+    "api/**/*.ts": { "maxDuration": 30 }
   }
 }`) },
    ],
  };
  const viteCfg = {
    path: 'vite.config.ts', status: 'M',
    hunks: [
      { old: 8, neu: 8, gap: 7, lines: S(
`   build: {
-    sourcemap: true,
+    sourcemap: false,
+    chunkSizeWarningLimit: 1500,
     target: 'es2022',
   },`) },
    ],
  };

  // ── Runden je Terminal ────────────────────────────────────────────
  const T = {
    t1: { cli: 'claude', rounds: [
      { prompt: 'Lies dir die Tests an, warum schlagen die fehl?', at: min(48),
        md: 'Zwei Tests schlagen fehl, beide im Parser:\n\n1. **404 wirft statt leerem Array** — `parseBoard` ruft bei 404 trotzdem `res.json()` auf.\n2. **Fehlender Titel** — `toPin` übernimmt `undefined`.\n\nSoll ich beides fixen?',
        steps: [
          { k: 'run', cmd: 'npm test', exit: 1, ms: 8400, out: ' FAIL  tests/parser.test.ts > liefert ein leeres Array bei 404\n   SyntaxError: Unexpected token < in JSON at position 0\n FAIL  tests/parser.test.ts > übernimmt den Titel\n\n Tests  2 failed | 25 passed (27)' },
          { k: 'read', path: 'tests/parser.test.ts', info: '96 Zeilen' },
          { k: 'read', path: 'src/parser.ts', info: '88 Zeilen' },
          { k: 'search', q: 'res.json()', info: '3 Treffer in 2 Dateien' },
        ], files: [] },
      { prompt: 'Ja, fix beides. Und mach den Timeout größer, nachts ist Pinterest langsam.', at: min(31),
        md: 'Erledigt. Der Parser gibt bei **404** jetzt ein leeres Array zurück und wirft bei anderen Fehlern einen eigenen `FetchError`. Fehlende Titel werden zu „Ohne Titel“.\n\nDer Timeout steht jetzt auf **15 s** statt 5 s.\n\n| Test | vorher | jetzt |\n|---|---|---|\n| Parser | 2 rot | grün |\n| Gesamt | 25/27 | **28/28** |',
        steps: [
          { k: 'say', text: 'Ich fange mit dem 404-Fall an und lege dafür eine eigene Fehlerklasse an.' },
          { k: 'create', file: 2 },
          { k: 'edit', file: 0 },
          { k: 'edit', file: 1 },
          { k: 'edit', file: 3 },
          { k: 'run', cmd: 'npm test', exit: 0, ms: 7900, out: ' ✓ tests/parser.test.ts (12)\n ✓ tests/fetch.test.ts (9)\n ✓ tests/board.test.ts (7)\n\n Tests  28 passed (28)\n Duration  7.62s' },
        ], files: [parserTs, fetchTs, errorsTs, parserTest] },
      { prompt: 'Räum noch die alte Fixture weg und schreib in die README, wie man nur den Parser testet.', at: min(4),
        md: 'Fertig:\n\n- `tests/fixtures/board-old.json` gelöscht — wurde von keinem Test mehr benutzt.\n- README um den Befehl für die Parser-Tests ergänzt.\n\nAlle **28 Tests** laufen weiter grün.',
        steps: [
          { k: 'search', q: 'board-old.json', info: 'keine Treffer außer der Datei selbst' },
          { k: 'delete', file: 1 },
          { k: 'read', path: 'README.md', info: '42 Zeilen' },
          { k: 'edit', file: 0 },
          { k: 'run', cmd: 'npm test', exit: 0, ms: 7700, out: ' Tests  28 passed (28)\n Duration  7.41s' },
          { k: 'run', cmd: 'git status --short', exit: 0, ms: 90, out: ' M README.md\n M src/fetch.ts\n M src/parser.ts\n M tests/parser.test.ts\n D tests/fixtures/board-old.json\n?? src/errors.ts' },
        ], files: [readme, oldFixture] },
    ] },
    t2: { cli: 'codex', rounds: [
      { prompt: 'Richte eine Log-Rotation ein, max 10 MB pro Datei.', at: min(12),
        md: 'Log-Rotation ist drin. Ab **10 MB** wird `server.log` zu `server.log.1` verschoben, höchstens **5** alte Logs bleiben.\n\nNeuer Test: `npm run test:rotate`.',
        steps: [
          { k: 'search', q: 'appendFileSync', info: '1 Treffer' },
          { k: 'read', path: 'src/logger.ts', info: '31 Zeilen' },
          { k: 'create', file: 1 },
          { k: 'edit', file: 0 },
          { k: 'edit', file: 2 },
          { k: 'run', cmd: 'npm run build', exit: 0, ms: 3100, out: '> tsc\n' },
        ], files: [loggerTs, rotateTs, pkgJson] },
    ] },
    t3: { cli: 'gemini', rounds: [
      { prompt: 'Die API ist aus Europa langsam. Kannst du das beheben?', at: min(26),
        md: 'Die Funktionen liefen in **Washington (iad1)**. Ich habe die Region auf **Frankfurt (fra1)** gestellt und die maximale Laufzeit auf 30 s erhöht.\n\nNach dem nächsten Deploy sollte die Antwortzeit aus Europa deutlich sinken.',
        steps: [
          { k: 'web', url: 'vercel.com/docs/functions/regions', info: 'Dokumentation gelesen' },
          { k: 'read', path: 'vercel.json', info: '8 Zeilen' },
          { k: 'edit', file: 0 },
        ], files: [vercelJson] },
    ] },
    t5: { cli: 'opencode', rounds: [
      { prompt: 'Der Build warnt wegen großer Chunks und ist langsam.', at: min(9),
        md: 'Sourcemaps sind im Produktions-Build jetzt aus — das spart rund **40 %** Build-Zeit. Die Warnschwelle für Chunks liegt bei 1500 KB, weil die Spiel-Engine bewusst ein großes Paket ist.',
        steps: [
          { k: 'read', path: 'vite.config.ts', info: '24 Zeilen' },
          { k: 'edit', file: 0 },
          { k: 'run', cmd: 'npm run build', exit: 0, ms: 41200, out: 'vite v6 building for production…\n✓ 812 modules transformed.\ndist/assets/engine-4f1a.js  1,284.11 kB\n✓ built in 38.9s' },
        ], files: [viteCfg] },
    ] },
  };

  // Demo-Terminals: jedes läuft mit einem anderen CLI
  const D = window.TMS_DATA && window.TMS_DATA.sessions;
  if (D) {
    const set = (id, o) => { const s = D.find((x) => x.id === id); if (s) Object.assign(s, o); };
    set('t1', { cli: 'claude', taskState: 'done', task: 'Fixture entfernt, README ergänzt', answerNew: true });
    set('t2', { cli: 'codex', taskState: 'done', task: 'Log-Rotation eingerichtet', name: 'TMS Server', description: 'Codex' });
    set('t3', { cli: 'gemini', taskState: 'done', task: 'Region auf Frankfurt' });
    set('t5', { cli: 'opencode', taskState: 'done', task: 'Build beschleunigt' });
  }

  window.__verlaufDemo = T;
  window.__readerRequest = function (cardId, cb) {
    const t = T[cardId];
    setTimeout(() => {
      if (!t) return cb({ open: false, answers: [], reason: 'no-claude' });
      cb({ open: false, cli: t.cli, answers: t.rounds.map((r) => ({ ...r })) });
    }, 140);
  };
})();

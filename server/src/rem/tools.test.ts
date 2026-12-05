import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool, TOOL_SPECS, type ToolCtx } from './tools';
import { TerminalBoard } from './terminals';
import type { ScreenView } from '../terminal/emulator.mirror';

const PERM_SCREEN: ScreenView = {
  rows: ['Bash command', '  npm install sharp@0.34.2', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'],
  cursorX: 0, cursorY: 3, cols: 80,
};
const EMPTY: ScreenView = { rows: ['$ '], cursorX: 2, cursorY: 0, cols: 80 };
const ASK_SCREEN: ScreenView = {
  rows: ['Wohin soll deployt werden?', '❯ 1. Preview', '  2. Produktion', '', 'Enter to select'],
  cursorX: 0, cursorY: 1, cols: 80,
};

function ctx(over: Partial<ToolCtx> = {}, screen: ScreenView = PERM_SCREEN) {
  const board = new TerminalBoard({ sessions: () => [{ id: 't1' }, { id: 'g1' }], title: (id) => ({ t1: 'TMS Server', g1: 'Game Build' } as Record<string, string>)[id], device: 'Mac' });
  const log: string[] = [];
  const c: ToolCtx = {
    board, utterance: '', userSaidYes: false,
    readRecap: async () => 'Parser repariert, 27/27 Tests grün',
    screen: async () => screen,
    press: (sid, key) => { log.push(`press ${sid} ${JSON.stringify(key)}`); return true; },
    paste: async (sid, text) => { log.push(`paste ${sid} ${text}`); return true; },
    peerAction: (device, a) => { log.push(`peer ${device} ${a.action} ${a.sessionId} ${a.data ?? ''}`); },
    confirm: async () => true,
    ...over,
  };
  return { c, log };
}
const call = (name: string, args: object) => ({ id: 'x', name, args: JSON.stringify(args) });

test('TOOL_SPECS: alle Werkzeuge sind beschrieben — terminals nicht (die Liste steht im Prompt, das Werkzeug kostete eine Runde)', () => {
  assert.deepEqual(TOOL_SPECS.map((t) => t.function.name).sort(), ['approve', 'choose', 'learn', 'recap', 'screen', 'send_words', 'show', 'tell']);
});

test('approve: ohne Ja des Nutzers wird nichts gedrückt', async () => {
  const { c, log } = ctx();
  const r = await runTool(call('approve', { terminal: 'TMS Server' }), c);
  assert.deepEqual(log, []);
  assert.match(r.result, /nicht|kein/i);
});

test('approve: Frage schon weg → nichts gedrückt', async () => {
  const { c, log } = ctx({ userSaidYes: true }, EMPTY);
  const r = await runTool(call('approve', { terminal: 'TMS Server' }), c);
  assert.deepEqual(log, []);
  assert.match(r.result, /nicht mehr/);
});

test('approve: mit Ja und wartender Freigabe wird die Zustimmungstaste gedrückt', async () => {
  const { c, log } = ctx({ userSaidYes: true });
  const r = await runTool(call('approve', { terminal: 'TMS Server' }), c);
  assert.deepEqual(log, ['press t1 "\\r"']);
  assert.ok(r.ui?.card);
});

test('approve: eine Frage mit Auswahl ist keine Freigabe', async () => {
  const { c, log } = ctx({ userSaidYes: true }, ASK_SCREEN);
  await runTool(call('approve', { terminal: 'TMS Server' }), c);
  assert.deepEqual(log, []);
});

test('choose: nur bei einer offenen Frage und vorhandener Option', async () => {
  const { c, log } = ctx({}, ASK_SCREEN);
  await runTool(call('choose', { terminal: 'Game Build', option: 3 }), c);
  assert.deepEqual(log, []);
  await runTool(call('choose', { terminal: 'Game Build', option: 1 }), c);
  assert.deepEqual(log, ['press g1 "1"']);
});

test('send_words: genau die Worte des Nutzers ab dem Startwort', async () => {
  const { c, log } = ctx({ utterance: 'Schick an Game Build: Mach den Shader schneller, bitte.' });
  const r = await runTool(call('send_words', { terminal: 'Game Build', from_word: 'mach' }), c);
  assert.deepEqual(log, ['paste g1 Mach den Shader schneller, bitte.\r']);
  assert.ok(r.ui?.card);
});

// 06.12.: from a start word the model picked, "Sie halt da wirklich direkt einkaufen." went out.
test('send_words ohne „wörtlich“ und ohne Diktat → nichts senden, Rem soll selbst formulieren (tell)', async () => {
  const { c, log } = ctx({ utterance: 'Also ich hätte schon gerne mehr Druck, weil wir wollen, dass sie halt da wirklich direkt einkaufen.' });
  const r = await runTool(call('send_words', { terminal: 'Game Build', from_word: 'sie' }), c);
  assert.deepEqual(log, []);
  assert.match(r.result, /tell/);
});

test('send_words: „Schick das genau so rüber“ schickt seine vorige Nachricht ganz', async () => {
  const { c, log } = ctx({ utterance: 'Schick das genau so rüber.', previous: 'Der Countdown soll echt sein und der Shop nach 24 Stunden offline gehen.' });
  await runTool(call('send_words', { terminal: 'Game Build', from_word: 'schick' }), c);
  assert.deepEqual(log, ['paste g1 Der Countdown soll echt sein und der Shop nach 24 Stunden offline gehen.\r']);
});

test('tell: Rems eigene Anweisung, mit längerem Countdown (own), ohne Anführungszeichen', async () => {
  const seen: Array<boolean | undefined> = [];
  const { c, log } = ctx({ utterance: 'ich will mehr druck', confirm: async (_w: string, _t: unknown, own?: boolean) => { seen.push(own); return true; } });
  const r = await runTool(call('tell', { terminal: 'Game Build', message: '„Bitte mach die Verknappung maximal: echter 24-Stunden-Countdown, danach steigt der Preis.“' }), c);
  assert.deepEqual(log, ['paste g1 Bitte mach die Verknappung maximal: echter 24-Stunden-Countdown, danach steigt der Preis.\r']);
  assert.deepEqual(seen, [true]);
  assert.match(r.result, /deinen Worten/);
});

test('tell: zu kurz → nichts senden', async () => {
  const { c, log } = ctx();
  const r = await runTool(call('tell', { terminal: 'Game Build', message: 'ja' }), c);
  assert.deepEqual(log, []);
  assert.match(r.result, /zu kurz/);
});

test('send_words: Stopp im Countdown → nichts senden', async () => {
  const { c, log } = ctx({ utterance: 'schick an game build genau so: mach schneller', confirm: async () => false });
  await runTool(call('send_words', { terminal: 'Game Build', from_word: 'mach' }), c);
  assert.deepEqual(log, []);
});

test('Peer-Terminal: Freigabe geht über die App an das Gerät', async () => {
  const { c, log } = ctx({ userSaidYes: true });
  c.board.setPeers('Windows', [{ id: 'w1', name: 'Terminal 7', device: 'Windows', cli: 'claude', state: 'waiting', line: '', prompt: { kind: 'permission', question: 'Run?', options: ['Yes', 'No'] } }]);
  await runTool(call('approve', { terminal: 'Terminal 7' }), c);
  assert.deepEqual(log, ['peer Windows press w1 \r']);
});

test('unbekanntes Terminal oder Werkzeug kommt als Text zurück, nie als Absturz', async () => {
  const { c } = ctx();
  assert.match((await runTool(call('recap', { terminal: 'gibtsnicht' }), c)).result, /finde/i);
  assert.match((await runTool({ id: 'x', name: 'zaubern', args: '{' }, c)).result, /unbekannt/i);
});

test('unbekannter Name: das Ergebnis nennt die echten Terminals (sonst erfindet das Modell „beendet“)', async () => {
  const board = new TerminalBoard({ sessions: () => [{ id: 'd', processName: 'claude' }, { id: 'e', processName: 'zsh' }], title: (id) => (id === 'd' ? 'Improve LP' : 'Notizen'), device: 'Mac' });
  const r = await runTool({ id: 'x', name: 'recap', args: JSON.stringify({ terminal: 'Wetter App' }) }, { board, readRecap: async () => '', screen: async () => null, press: () => true, paste: async () => true, peerAction: () => {}, utterance: '', userSaidYes: false, confirm: async () => false } as never);
  assert.match(r.result, /Improve LP/);
  assert.match(r.result, /Notizen/);
  assert.match(r.result, /nicht beendet|läuft noch|nie.*beendet/i);
});

test('approve, aber keine Freigabe offen und Claude wartet auf eine Antwort → seine Worte gehen wörtlich raus (mit Countdown)', async () => {
  const board = new TerminalBoard({ sessions: () => [{ id: 'r1', processName: 'claude' }], title: () => 'Rems room', device: 'Mac' });
  const asked: string[] = [];
  const { c, log } = ctx({ board, userSaidYes: true, utterance: 'Ja, bitte.', confirm: async (w) => { asked.push(w); return true; } },
    { rows: ['Passt der Plan so?', '', '╭──────╮', '│ >    │', '╰──────╯', '  ? for shortcuts'], cursorX: 4, cursorY: 3, cols: 80 });
  const r = await runTool(call('approve', { terminal: 'Rems room (Mac, claude)' }), c);
  assert.deepEqual(asked, ['Ja, bitte.']);
  assert.deepEqual(log, ['paste r1 Ja, bitte.\r']);
  assert.match(r.result, /gesendet/i);
});

test('tell bei „genau so“: seine Worte statt ihrer Umformulierung (Probe 06.12.)', async () => {
  const { c, log } = ctx({ utterance: 'Ja, schick das genau so rüber an Game Build.', previous: 'Der Button soll grün sein und oben rechts stehen, nicht unten.' });
  await runTool(call('tell', { terminal: 'Game Build', message: 'Ich will den Button grün und oben rechts.' }), c);
  assert.deepEqual(log, ['paste g1 Der Button soll grün sein und oben rechts stehen, nicht unten.\r']);
});

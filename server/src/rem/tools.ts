/**
 * What Rem can do with the terminals. Two rules are enforced here, not left
 * to the model: an approval is only pressed after the user said yes and only
 * while the question is still on screen; words sent to a terminal are the
 * user's own, cut from what they said.
 */
import { classifyScreen } from '../notifications/prompt.classifier';
import type { ScreenView } from '../terminal/emulator.mirror';
import type { ToolCall, ToolSpec } from './llm';
import type { RemTerminal, TerminalBoard } from './terminals';
import { forwardIntent, wantsVerbatim, verbatimMessage, dictatedMessage } from './text';

export interface RemCard {
  id: string;
  terminal: string;
  name: string;
  device: string;
  tag: string;
  tagKind: 'ok' | 'wait' | 'ask' | 'info';
  body: string;
  command?: string;
  options?: string[];
  done?: string;
}
export type RemPanel =
  | { kind: 'overview' }
  | { kind: 'recap'; terminal: string; name: string; text: string }
  | { kind: 'terminal'; terminal: string; name: string; lines: string[]; cols?: number }
  | { kind: 'learn'; word: string; meaning: string; lang: 'russian' }
  | { kind: 'close' };
export interface RemUi { card?: RemCard; panel?: RemPanel; sources?: string[] }

export interface PeerAction { sessionId: string; action: 'press' | 'paste'; data?: string }

export interface ToolCtx {
  board: TerminalBoard;
  /** What the user said in this turn — the only source of words sent to a terminal. */
  utterance: string;
  /** The user clearly agreed in this turn ("ja", "mach", …). */
  userSaidYes: boolean;
  readRecap(sid: string): Promise<string>;
  screen(sid: string): Promise<ScreenView | null>;
  /** The panel's text: recent lines with the scrollback (the model still reads the screen). */
  recent?(sid: string): Promise<{ lines: string[]; cols: number } | null>;
  press(sid: string, key: string): boolean;
  paste(sid: string, text: string): Promise<boolean>;
  peerAction(device: string, a: PeerAction): void;
  /** Shows the words with a short countdown; false = the user stopped it. */
  confirm(text: string, target: RemTerminal, own?: boolean): Promise<boolean>;
  /** His message before this one ("schick das genau so" means that one). */
  previous?: string | null;
  /** The terminal the talk is about (last one used or announced) — for "sag ihm noch …". */
  focus?: RemTerminal | null;
}

const term = { type: 'string', description: 'Name des Terminals (wie in terminals())' };
const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolSpec =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

export const TOOL_SPECS: ToolSpec[] = [
  // No 'terminals' tool: the list is in the system prompt of every turn — offering it cost a whole extra round (~1 s). runTool still answers it.
  fn('recap', 'Was in einem Terminal zuletzt passiert ist (für eine Zusammenfassung). Zeigt das Paneel.', { terminal: term }, ['terminal']),
  fn('screen', 'Die letzten Zeilen des Bildschirms eines Terminals.', { terminal: term }, ['terminal']),
  fn('approve', 'Drückt die Zustimmung einer wartenden Freigabe. NUR wenn der Nutzer in diesem Satz klar zugestimmt hat.', { terminal: term }, ['terminal']),
  fn('choose', 'Wählt eine Option einer offenen Frage (1, 2, …) — nur auf Wunsch des Nutzers.', { terminal: term, option: { type: 'integer' } }, ['terminal', 'option']),
  fn('tell', 'Gibt einem Terminal eine Anweisung, die DU aus eurem Gespräch formulierst – der Normalfall, wenn er dort etwas will. Vollständig und für sich verständlich: was er will, wo, wie und warum, mit allen Details, die er genannt hat (auch aus früheren Sätzen). Aus seiner Sicht geschrieben („ich“ = er), Deutsch, ohne Anrede an dich. Nur was er gesagt oder gemeint hat – keine eigenen Umsetzungsideen dazu; das Wie überlässt du dem Terminal, wenn er es nicht genannt hat.', { terminal: term, message: { type: 'string' } }, ['terminal', 'message']),
  fn('send_words', 'Schickt seine Worte WÖRTLICH an ein Terminal – nur wenn er es so will („genau so“, „wörtlich“, „eins zu eins“) oder diktiert („Sag Claude: …“). from_word: erstes Wort der Nachricht.', { terminal: term, from_word: { type: 'string' } }, ['terminal', 'from_word']),
  fn('show', 'Öffnet ein Paneel: overview (alle Terminals), terminal, recap — oder close.', { kind: { type: 'string', enum: ['overview', 'terminal', 'recap', 'close'] }, terminal: term }, ['kind']),
  fn('learn', 'Zeigt eine russische Lernkarte (Wort auf Kyrillisch + Bedeutung).', { word: { type: 'string' }, meaning: { type: 'string' } }, ['word', 'meaning']),
];

const localDevice = (ctx: ToolCtx): string => ctx.board.device;

let cardSeq = 0;
const card = (t: RemTerminal, c: Omit<RemCard, 'id' | 'terminal' | 'name' | 'device'>): RemCard =>
  ({ id: `c${++cardSeq}`, terminal: t.id, name: t.name, device: t.device, ...c });

/** His words into a terminal, after the short countdown on the phone. */
export async function sendWords(t: RemTerminal, words: string, ctx: ToolCtx, own = false): Promise<{ result: string; ui?: RemUi }> {
  if (!(await ctx.confirm(words, t, own))) return { result: 'Der Nutzer hat das Senden gestoppt.' };
  if (t.device !== localDevice(ctx)) ctx.peerAction(t.device, { sessionId: t.id, action: 'paste', data: words });
  else if (!(await ctx.paste(t.id, words + '\r'))) return { result: 'Das Terminal reagiert nicht.' };
  return { result: own ? 'Gesendet, in deinen Worten.' : 'Wörtlich gesendet.', ui: { card: card(t, { tag: 'gesendet', tagKind: 'ok', body: words, done: 'Gesendet' }) } };
}

/** Her wording of an instruction: no quotes around it, no "Claude," in front. */
export function ownWords(message: string): string | null {
  const m = message.trim().replace(/^["„“”'»«]+|["„“”'»«]+$/g, '').replace(/^(claude|codex|gemini)\s*[,:]\s*/i, '').trim();
  return m.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length >= 3 ? m : null;
}

export async function runTool(call: ToolCall, ctx: ToolCtx): Promise<{ result: string; ui?: RemUi }> {
  let args: Record<string, unknown> = {};
  try { args = JSON.parse(call.args || '{}'); } catch { /* treated as no arguments */ }
  const name = String(args.terminal ?? '');
  const target = (): RemTerminal | null => (name ? ctx.board.find(name) : null);
  // Never a dead end: the model gets the real names — without them it invented "that terminal has ended".
  const missing = (() => {
    const near = name ? ctx.board.closest(name) : [];
    const all = ctx.board.list().map((t) => `${t.name} (${t.device})`).join(', ');
    const never = 'Sag nie, ein Terminal sei beendet, solange es in der Liste steht.';
    return near.length
      ? { result: `Ich finde kein Terminal, das genau „${name}“ heißt. Gemeint ist wohl: ${near.map((t) => t.name).join(' oder ')}. Ist es eindeutig eins davon, ruf das Werkzeug gleich mit diesem Namen nochmal auf; sonst frag kurz nach. ${never}` }
      : { result: `Ich finde kein Terminal „${name}“. Es gibt gerade: ${all || 'keine'}. Ist eines davon gemeint, ruf das Werkzeug mit seinem Namen nochmal auf; sonst frag nach. ${never}` };
  })();

  switch (call.name) {
    case 'terminals': {
      const list = ctx.board.list().map((t) => ({ name: t.name, device: t.device, cli: t.cli, state: t.state, task: t.line || undefined, question: t.prompt?.question }));
      return { result: JSON.stringify(list) };
    }
    case 'recap': {
      const t = target(); if (!t) return missing;
      if (t.device !== localDevice(ctx)) return { result: 'Zusammenfassungen gehen nur für Terminals auf dem Mac.' };
      const text = await ctx.readRecap(t.id);
      return { result: text || 'Kein Verlauf gefunden.', ui: { panel: { kind: 'recap', terminal: t.id, name: t.name, text } } };
    }
    case 'screen': {
      const t = target(); if (!t) return missing;
      const s = t.device === localDevice(ctx) ? await ctx.screen(t.id) : null;
      if (!s) return { result: 'Den Bildschirm sehe ich gerade nicht.' };
      const lines = s.rows.filter((r, i, a) => r.trim() || i < a.length - 1).slice(-30);
      // He sees the whole recent conversation, at the terminal's width (06.12.: cut off, wrapped wrong).
      const full = await ctx.recent?.(t.id).catch(() => null);
      return { result: lines.join('\n'), ui: { panel: { kind: 'terminal', terminal: t.id, name: t.name, lines: full?.lines.length ? full.lines : lines, cols: full?.cols ?? s.cols } } };
    }
    case 'approve': {
      const t = target(); if (!t) return missing;
      if (!ctx.userSaidYes) return { result: 'Nicht gedrückt: Der Nutzer hat noch nicht zugestimmt. Frag ihn.' };
      if (t.device !== localDevice(ctx)) {
        if (t.prompt?.kind !== 'permission') return { result: 'Dort wartet keine Freigabe, die ich drücken kann.' };
        ctx.peerAction(t.device, { sessionId: t.id, action: 'press', data: '\r' });
        return { result: 'Gedrückt.', ui: { card: card(t, { tag: 'erledigt', tagKind: 'ok', body: '', done: 'Ja gedrückt' }) } };
      }
      const screen = await ctx.screen(t.id);
      const cls = screen ? classifyScreen(screen) : null;
      if (!cls || cls.key === null || (cls.kind !== 'permission' && cls.kind !== 'confirm')) {
        // An AI waiting at its input ("Passt der Plan?"): his yes is an answer — sent as he said it.
        if (t.cli && cls?.kind === 'none' && ctx.utterance.trim()) return sendWords(t, ctx.utterance.trim(), ctx);
        return { result: 'Die Frage ist nicht mehr da — nichts gedrückt.' };
      }
      if (!ctx.press(t.id, cls.key)) return { result: 'Das Terminal reagiert nicht.' };
      return { result: 'Gedrückt.', ui: { card: card(t, { tag: 'erledigt', tagKind: 'ok', body: '', done: 'Ja gedrückt' }) } };
    }
    case 'choose': {
      const t = target(); if (!t) return missing;
      const n = Number(args.option);
      if (t.device !== localDevice(ctx)) {
        if (t.prompt?.kind !== 'question' || !(n >= 1 && n <= t.prompt.options.length)) return { result: 'Diese Option gibt es dort nicht.' };
        ctx.peerAction(t.device, { sessionId: t.id, action: 'press', data: String(n) });
        return { result: `Option ${n} gewählt.` };
      }
      const screen = await ctx.screen(t.id);
      const cls = screen ? classifyScreen(screen) : null;
      if (!cls || cls.kind !== 'question' || !cls.options.some((o) => o.n === n)) return { result: 'Diese Option gibt es dort nicht (mehr).' };
      if (!ctx.press(t.id, String(n))) return { result: 'Das Terminal reagiert nicht.' };
      return { result: `Option ${n} gewählt.`, ui: { card: card(t, { tag: 'erledigt', tagKind: 'ok', body: '', done: `${n} · ${cls.options.find((o) => o.n === n)?.text ?? ''}` }) } };
    }
    case 'tell': {
      const t = (name ? ctx.board.find(name) : null) ?? (!name ? ctx.focus ?? null : null); if (!t) return missing;
      // He asked for his own words ("genau so", "wörtlich"): those, whatever she wrote (probe 06.12.: 2 of 2 reworded).
      if (wantsVerbatim(ctx.utterance)) {
        const his = verbatimMessage(ctx.utterance, ctx.previous ?? null);
        if (his) return sendWords(t, his, ctx);
      }
      const words = ownWords(String(args.message ?? ''));
      if (!words) return { result: 'Nicht gesendet: Die Anweisung ist leer oder zu kurz. Formuliere sie vollständig.' };
      return sendWords(t, words, ctx, true);
    }
    case 'send_words': {
      const t = (name ? ctx.board.find(name) : null) ?? (!name ? ctx.focus ?? null : null); if (!t) return missing;
      // Word for word only when he asked for it or dictated (06.12.: from a start word the model
      // picked, "Sie halt da wirklich direkt einkaufen." went out — a piece of his sentence).
      // Dictated: a colon or comma right after the addressee ("Schick an Game Build: …").
      const fw = forwardIntent(ctx.utterance, (n) => ctx.board.find(n));
      if (wantsVerbatim(ctx.utterance)) {
        const words = verbatimMessage(ctx.utterance, ctx.previous ?? null);
        if (!words) return { result: 'Nicht gesendet: Welche Worte genau rausgehen sollen, ist unklar. Frag ihn kurz.' };
        return sendWords(t, words, ctx);
      }
      const dictated = dictatedMessage(ctx.utterance) ?? (fw && (fw.sep === ':' || fw.sep === ',') ? fw.message : null);
      if (dictated) return sendWords(t, dictated, ctx);
      return { result: 'Nicht gesendet: Er hat nicht gesagt, dass es wörtlich raus soll. Formuliere die Anweisung selbst – vollständig, mit allem, was er dazu gesagt hat – und schick sie mit tell.' };
    }
    case 'show': {
      const kind = String(args.kind ?? '');
      if (kind === 'overview') return { result: 'Übersicht offen.', ui: { panel: { kind: 'overview' } } };
      if (kind === 'close') return { result: 'Geschlossen.', ui: { panel: { kind: 'close' } } };
      if (kind === 'recap') return runTool({ ...call, name: 'recap' }, ctx);
      if (kind === 'terminal') return runTool({ ...call, name: 'screen' }, ctx);
      return { result: 'Unbekanntes Paneel.' };
    }
    case 'learn':
      return { result: 'Lernkarte gezeigt.', ui: { panel: { kind: 'learn', word: String(args.word ?? ''), meaning: String(args.meaning ?? ''), lang: 'russian' } } };
    default:
      return { result: `Unbekanntes Werkzeug ${call.name}.` };
  }
}

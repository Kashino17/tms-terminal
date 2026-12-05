/**
 * One open Rem Live room: listen → ask the model → speak sentence by sentence.
 *
 * A turn streams the model's answer, cuts it into sentences the moment each
 * is complete and voices them one after another, never more than LOOK_AHEAD
 * pieces ahead of what the phone is playing. Tool calls run between rounds
 * (at most MAX_ROUNDS). Anything new from the user cancels the running turn.
 * Terminal events (done, waiting, asking) become a card and a short sentence
 * — after the current turn, never in the middle of one.
 */
import type { ClipKind, ClipLibrary } from './clips';
import { LlmOffline, type ChatMsg, type LlmEvent, type ToolCall, type ToolSpec, type Backchannel } from './llm';
import type { RemMemory } from './memory';
import { systemPrompt, situation } from './persona';
import type { RemTerminal, RemTermState, TerminalBoard } from './terminals';
import { normName, likeness } from './terminals';
import { langOf, langRuns, sayNumbers, SentenceStream, speakable, splitActions, claimsGone, claimsAction, claimsMachine, forwardIntent, echoOfRecent, showIntent, claimsShow, wantsVerbatim } from './text';
import { runTool, sendWords, TOOL_SPECS, type RemCard, type RemPanel, type ToolCtx } from './tools';

export const LOOK_AHEAD = 2;
const MAX_ROUNDS = 4;
/** The phone shows the words with a 3 s countdown; without any answer nothing is sent. */
const CONFIRM_TIMEOUT_MS = 8000;
/** Tools that only change what the room shows — their result tells the model nothing new. */
const DISPLAY_TOOLS = new Set(['show', 'learn']);
/** Tools that read before Rem can answer (another model round follows): she says so right away. */
const LOOKUP_TOOLS = new Set(['recap', 'screen']);
const LOOKUP_FILLERS = ['Moment, ich schau kurz rein.', 'Warte, ich schau mal nach.', 'Sekunde, ich guck rein.'];
/** The model gave nothing to say (misheard words, empty answer): Rem never stays silent. */
const NOTHING_HEARD = 'Hm, das hab ich nicht ganz verstanden. Sagst du es nochmal?';
const YES_RE = /^\s*(ja|jap|jo|yes|klar|okay|ok|mach|drück|gerne|bitte ja)\b/i;

export type RemState = 'listen' | 'think' | 'speak' | 'wait' | 'sleep';
export interface RemSpeech { turn: number; seq: number; text: string; lang: 'german' | 'russian'; audio: string; ms: number; envelope: number[]; last: boolean }
export type RemOut =
  | { type: 'rem:state'; payload: { state: RemState } }
  | { type: 'rem:speech'; payload: RemSpeech }
  | { type: 'rem:text'; payload: { turn: number; text: string } }
  | { type: 'rem:card'; payload: RemCard }
  | { type: 'rem:panel'; payload: RemPanel }
  | { type: 'rem:sources'; payload: { urls: string[] } }
  | { type: 'rem:terminals'; payload: { terminals: RemTerminal[] } }
  | { type: 'rem:confirm'; payload: { id: string; text: string; own?: boolean; secs?: number; target: { id: string; name: string; device: string } } }
  /** He talked over her: the phone stops her voice now. */
  | { type: 'rem:interrupt'; payload: { turn: number } }
  /** Her reaction clips, sent once to the phone (played later by id). */
  | { type: 'rem:clips'; payload: { clips: Array<{ id: string; kind: ClipKind; text: string; ms: number; audio: string }> } }
  /** Play a clip: now (after a stop), or `after` the piece that is playing (she laughs along, then goes on). */
  | { type: 'rem:clip'; payload: { id: string; text: string; ms: number; after?: boolean } }
  /** Someone talks over her: her voice quieter (on) or back to full (off). */
  | { type: 'rem:duck'; payload: { on: boolean } };

export interface RemDeps {
  send(msg: RemOut): void;
  /** Her listening sound for a pause in his telling (none: she stays quiet in his pauses). */
  backchannel?(model: string, context: string, partial: string): Promise<Backchannel>;
  /** Her reaction clips (none: she reacts as before, by going quiet). */
  clips?: Pick<ClipLibrary, 'all' | 'pick' | 'audio' | 'has'>;
  model(): Promise<string | null>;
  llm(req: { model: string; messages: ChatMsg[]; tools: ToolSpec[]; signal: AbortSignal }): AsyncIterable<LlmEvent>;
  /** A heard sentence clearly meant for someone else (people in his room, a call, TV)? */
  elsewhere?(model: string, context: string, heard: string): Promise<boolean>;
  /** What happened in a terminal lately, in 1–2 sentences (the hub keeps it fresh). */
  brief?(id: string): string | null;
  synth(text: string, opts: { ref?: string; refText?: string; lang?: 'german' | 'russian'; leadMs?: number }): Promise<{ audio: Buffer; ms: number; envelope: number[] }>;
  voice: { ref: string; refText: string };
  board: TerminalBoard;
  memory: RemMemory;
  toolBase: Omit<ToolCtx, 'utterance' | 'userSaidYes' | 'confirm'>;
  now?: () => Date;
  /** Server log (the user cannot see it; it is how a failure on the phone gets found). */
  log?: (line: string) => void;
  /** False: another room announces (the bubble stays quiet while the app's room is open). */
  announce?: () => boolean;
}

interface Turn {
  id: number;
  ctl: AbortController;
  seq: number;
  /** Voicing runs one sentence after another on this chain. */
  chain: Promise<void>;
  urls: string[];
  spokeAny: boolean;
  /** A piece of this turn was queued (pauses count only after the first). */
  voiced?: boolean;
  /** A tool ran in this turn: only then may Rem say a terminal is gone (the tool told her). */
  toolsUsed?: boolean;
  /** An action tool (approve, choose, send_words) ran: only then may she say she did something. */
  acted?: boolean;
  /** Everything voiced, to see whether the turn ended with an offer ("Soll ich ihm sagen …?"). */
  spoken: string;
  /** Each piece's words by seq: an interruption keeps only what was played. */
  texts?: string[];
  /** Her answer is in the memory already (an interruption then shortens it). */
  stored?: boolean;
  /** The terminal the turn was about: the last one a tool touched, or the announced one. */
  about?: RemTerminal;
  /** The model judged the sentence not meant for her ([still]): no voice, nothing kept. */
  silent?: boolean;
  /** When his sentence arrived (for the log: sentence → first sound). */
  heardAt?: number;
  /** A panel went up this turn (no second one from her "ich zeig's dir"). */
  shown?: boolean;
  /** His spoken sentence this turn answers (he may go on: then it is merged, see hear()). */
  heard?: string;
  /** His sentence is in the memory (a merge takes it out again). */
  userStored?: boolean;
  /** A thinking sound ("Hm…") went out first: her answer drops its own leading "Hm". */
  fillered?: boolean;
  answerLogged?: boolean;
}

/** He talked over her a moment ago: she takes it up like a person, briefly. */
const CUT_NOTE_MS = 20_000;
const CUT_NOTE = '(Er ist dir eben ins Wort gefallen – völlig okay. Geh kurz und locker darauf ein („Ja, klar –“, „Okay, sag –“) und antworte dann auf das, was er jetzt sagt.)';
/** A sentence judged "not for her" still joins what he says within this time (it may have been for her). */
const SILENT_CARRY_MS = 30_000;
/** He goes on speaking before she answers: within this time his words join the sentence. */
const MERGE_MS = 15_000;
/** No sound of hers this long after his sentence: a short thinking sound fills the gap. */
const FILLER_MS = 800;
/** Pre-voiced at room open, so they cost no voice time: for a question, for a statement. */
export const FILLERS = { ask: ['Hmm, Moment.', 'Mhm, warte kurz.', 'Hm, lass mich schauen.'], tell: ['Mhm.', 'Ah, okay.', 'Ja, verstehe.'] } as const;
const ASK_RE = /\?\s*$|^\W*(?:rem\W+)?(?:was|wie|wo|wann|warum|wieso|weshalb|wer|welche\w*|kannst|könntest|hast|ist|sind|gibt|weißt|meinst|soll|sollen)\b/i;
/** Her answer's own leading "Hm, …" after a filler said it already. */
const LEAD_HM_RE = /^(?:h+m+|m+h+m+|ah,? okay|okay|ja,? (?:klar|verstehe))\s*[,.…!]*\s+(?=\S)/i;

/** The model reads only the newest messages: fast, and old lines pull her tone back less. */
const MODEL_HISTORY = 12;

/** Her answer when a sentence was not meant for her (he talks to someone else, background voices). */
const STILL_RE = /^\W*still\W*$/i;
/** How long "ihm" means the terminal last talked about. */
const FOCUS_TTL_MS = 10 * 60_000;
/** Her own sentences this long ago can still come back through the phone's mic. */
const ECHO_WINDOW_MS = 60_000;

/** How much of a terminal's screen goes into an announcement (prompt time ≈ 2.4 ms per token). */
const NOTE_ROWS = 25;
const NOTE_CHARS = 1800;

function eventCard(t: RemTerminal): Omit<RemCard, 'id'> {
  const base = { terminal: t.id, name: t.name, device: t.device };
  if (t.state === 'done') return { ...base, tag: 'fertig', tagKind: 'ok', body: t.line };
  if (t.state === 'waiting') return { ...base, tag: 'wartet', tagKind: 'wait', body: t.prompt?.question ?? '', options: t.prompt?.options };
  const q = (t.prompt?.question ?? '').slice(0, 120);
  return { ...base, tag: 'fragt', tagKind: 'ask', body: q, options: t.prompt?.options };
}

/** The fixed sentence (no model): the first event in full, more as a short add-on. */
function eventLine(t: RemTerminal, more: boolean): string {
  if (more) return t.state === 'done' ? `${t.name} ist auch fertig.` : `Und ${t.name} braucht dich.`;
  if (t.state === 'done') return `${t.name} ist fertig.`;
  if (t.state === 'waiting') return `${t.name} wartet auf eine Freigabe. Soll ich Ja drücken?`;
  const q = (t.prompt?.question ?? '').slice(0, 120);
  return q ? `${t.name} fragt: ${q}` : `${t.name} hat eine Frage an dich.`;
}

/** Tools that change something in a terminal. */
/** "Oh – sorry, sag du." at most this often; in between the short "Ja? Sag.". */
const SORRY_EVERY_MS = 3 * 60_000;
/** Her "mhm" in his pauses at most this often. */
const BACKCHANNEL_EVERY_MS = 5_000;
const ACTION_TOOLS = new Set(['approve', 'choose', 'send_words', 'tell']);
/** How long Rem's offer stands for a plain "ja". */
const OFFER_TTL_MS = 3 * 60_000;
const OFFER_RE = /\b(soll ich|willst du,? dass ich|möchtest du,? dass ich)\b[^?]{0,80}\b(sag\w*|ausricht\w*|weiterleit\w*|schick\w*|send\w*|drück\w*|antwort\w*|bestätig\w*|freigeb\w*|zustimm\w*|loslegen)\b[^?]*\?/i;
function offerIn(spoken: string): boolean { return OFFER_RE.test(spoken); }
/** "Soll ich dir zeigen, was er macht?" — a yes opens it (the server does, not the model). */
const SHOW_OFFER_RE = /\b(soll ich|willst du|möchtest du|magst du)\b[^?]{0,80}\b(zeig\w*|aufmach\w*|öffn\w*|anzeig\w*|sehen|anschau\w*)\b[^?]*\?/i;
/** "Ja", "Ja, bitte", "Klar, mach" — a plain yes, nothing of his own to send along. */
function isShortYes(t: string): boolean {
  return YES_RE.test(t) && t.split(/\s+/).length <= 4 && !/\b(nein|nicht|aber|warte|erst)\b/i.test(t);
}
function toolTerminal(args: string): string {
  try { const a = JSON.parse(args || '{}'); return typeof a.terminal === 'string' ? a.terminal : ''; } catch { return ''; }
}
function ackLine(result: string, name: string): string {
  if (/^Gedrückt/.test(result)) return `Erledigt, bei ${name} ist Ja gedrückt.`;
  if (/^Wörtlich gesendet/.test(result)) return `Erledigt, ${name} hat deine Nachricht.`;
  if (/gestoppt/.test(result)) return 'Okay, ich hab nichts geschickt.';
  return result;
}

let turnSeq = 0;
let confirmSeq = 0;

export class RemSession {
  private open_ = false;
  private turn: Turn | null = null;
  /** The last turn with voice — the phone may still play it after the model is done. */
  private lastTurn: Turn | null = null;
  private played_ = -1;
  private wake: (() => void) | null = null;
  private pendingEvents: Array<{ t: RemTerminal; prev: RemTermState }> = [];
  private confirms = new Map<string, (ok: boolean) => void>();
  /** Rem's last turn ended offering to act on this terminal ("Soll ich ihm sagen …?"). */
  private offer: { terminal: string; at: number } | null = null;
  /** The terminal the talk is about: "sag ihm noch …" goes there. */
  private focus: { id: string; at: number } | null = null;
  /** She offered to show a terminal; his short yes opens it. */
  private showOffer: { terminal: string; at: number } | null = null;
  private yesToShow: string | null = null;
  /** For the next turn of his: he said yes to her offer to pass something on (she words it). */
  private offerNote = '';
  /** Her last backchannel, and one being chosen right now. */
  private bcAt = -Infinity;
  private bcBusy = false;
  /** When she last said "Oh – sorry, sag du." (then "Ja? Sag." for a while). */
  private sorryAt = -Infinity;
  /** What she said lately (for her own voice coming back through the mic). */
  private said: Array<{ at: number; text: string }> = [];
  private offBoard: () => void;

  constructor(private deps: RemDeps) {
    this.offBoard = deps.board.onChange((t, prev) => this.event(t, prev));
  }

  get isOpen(): boolean { return this.open_; }

  open(greet = false): void {
    this.sendTerminals();
    // Already open (back from the bubble, a reconnect): a running turn keeps its state.
    if (this.open_) return;
    this.open_ = true;
    this.setState('listen');
    this.warmFillers();
    if (greet) this.startTurn('(Der Nutzer hat gerade den Raum geöffnet. Begrüß ihn kurz und sag, was bei den Terminals anliegt.)', false);
  }

  close(): void {
    this.open_ = false;
    this.abort();
    this.pendingEvents = [];
  }

  dispose(): void { this.close(); this.offBoard(); }

  /** What the user said (voice: from the mic) or typed. */
  hear(text: string, opts: { voice?: boolean } = {}): void {
    let t = text.trim();
    if (!t) return;
    // Her own words through the phone's speaker (field 05.12.: her sentence came back as his).
    const now = this.nowMs();
    this.said = this.said.filter((x) => now - x.at < ECHO_WINDOW_MS);
    if (opts.voice && echoOfRecent(t, this.said.map((x) => x.text))) { this.log('[rem] heard her own words — dropped'); return; }
    // He went on talking while she was still thinking (the mic stays on now): one sentence,
    // answered as a whole — not two answers, and not the first half's answer.
    const cur = this.turn;
    const open: { heard: string; at: number; stored: boolean; ttl?: number } | null =
      cur?.heard && !cur.voiced && !cur.acted ? { heard: cur.heard, at: cur.heardAt ?? now, stored: !!cur.userStored } : this.carry;
    this.carry = null;
    if (opts.voice && open && now - open.at < (open.ttl ?? MERGE_MS)) {
      t = `${open.heard} ${t}`;
      if (open.stored) this.deps.memory.dropLast('user');
      this.log(`[rem] he went on — merged (${t.length} chars)`);
    }
    const offer = this.offer;
    this.offer = null;
    const showOffer = this.showOffer;
    this.showOffer = null;
    if (showOffer && this.nowMs() - showOffer.at < OFFER_TTL_MS && isShortYes(t)) this.yesToShow = showOffer.terminal;
    // A short yes to what Rem just offered is carried out here, not by the model: the
    // small model answered "Ja, bitte." with a made-up "done" (field test 05.12.).
    if (offer && this.nowMs() - offer.at < OFFER_TTL_MS && isShortYes(t)) {
      const target = this.deps.board.list().find((x) => x.id === offer.terminal);
      if (target) return this.carryOut(target, t);
    }
    // "Sag Truscon …", "Sag ihm, dass …": sent here, not by the model — it invented the start word
    // and nothing went out (field 05.12.). The countdown on the phone still lets him stop it.
    // A name only when the words really are it ("Truscon die Tests" is not a misheard "Truscon").
    const fw = forwardIntent(t, (n) => this.strictFind(n));
    // Dictated ("Sag Truscon: …", "Sag ihm, …") goes out as said; "Sag ihm, dass …" she words herself (06.12.).
    if (fw && !fw.reported && !wantsVerbatim(t)) {
      const target = fw.target === 'focus' ? this.focusTerminal() : fw.target;
      if (target) return this.forward(target, fw.message, t);
    }
    this.startTurn(t, true, undefined, opts.voice === true);
  }

  /** A terminal only when the words really are its name (misheard a little at most). */
  private strictFind(n: string): RemTerminal | null {
    const hit = this.deps.board.find(n);
    if (!hit) return null;
    const a = normName(n), b = normName(hit.name);
    return a === b || likeness(a, b) >= 0.8 ? hit : null;
  }

  /**
   * "Zeig mir …" (or a yes to her offer to show): the panel goes up here, before the model,
   * which then only talks about it. Returns a note for the model, or 'done' (closed, nothing to say).
   */
  private async showFirst(turn: Turn, text: string): Promise<string | 'done'> {
    const yes = this.yesToShow;
    this.yesToShow = null;
    const intent = yes ? { kind: 'terminal' as const, target: this.deps.board.list().find((x) => x.id === yes) ?? 'focus' as const } : showIntent(text, (n) => this.strictFind(n));
    if (!intent) return '';
    if (intent.kind === 'close') {
      this.deps.send({ type: 'rem:panel', payload: { kind: 'close' } });
      this.log(`[rem] turn ${turn.id}: show → close`);
      turn.shown = true;
      this.voice(turn, 'Mhm.');
      return 'done';
    }
    if (intent.kind === 'overview') {
      this.deps.send({ type: 'rem:panel', payload: { kind: 'overview' } });
      this.log(`[rem] turn ${turn.id}: show → overview`);
      turn.shown = true;
      return '(Vom System schon erledigt: Die Übersicht aller Terminals ist jetzt auf seinem Bildschirm offen. Sag nicht, dass du sie öffnest – sag kurz, was davon gerade wichtig ist.)';
    }
    const t = intent.target === 'focus' ? this.focusTerminal() : intent.target;
    if (!t) return '';
    const r = await runTool({ id: `s${turn.id}`, name: 'screen', args: JSON.stringify({ terminal: t.name }) }, { ...this.deps.toolBase, utterance: text, userSaidYes: false, confirm: async () => false });
    turn.about = t;
    turn.toolsUsed = true;
    if (!r.ui?.panel) return `(Vom System: Den Bildschirm von „${t.name}“ kann ich gerade nicht öffnen – ${r.result} Sag ihm das kurz.)`;
    this.deps.send({ type: 'rem:panel', payload: r.ui.panel });
    turn.shown = true;
    this.log(`[rem] turn ${turn.id}: show → ${t.name}`);
    return `(Vom System schon erledigt: „${t.name}“ ist jetzt auf seinem Bildschirm offen. Sag nicht, dass du es öffnest – sag kurz, was dort los ist. Bildschirm:\n${r.result.slice(-2500)})`;
  }

  /** The terminal being talked about; with just one open, that one. */
  private focusTerminal(): RemTerminal | null {
    const all = this.deps.board.list();
    if (this.focus && this.nowMs() - this.focus.at < FOCUS_TTL_MS) {
      const t = all.find((x) => x.id === this.focus!.id);
      if (t) return t;
    }
    return all.length === 1 ? all[0] : null;
  }

  private setFocus(t: RemTerminal | undefined | null): void { if (t) this.focus = { id: t.id, at: this.nowMs() }; }

  /** His words to a terminal (a plain yes to a waiting approval presses it). */
  private forward(t: RemTerminal, message: string, utterance: string): void {
    const turn = this.newTurn();
    turn.about = t;
    this.setFocus(t);
    this.deps.memory.add({ role: 'user', content: utterance });
    this.log(`[rem] turn ${turn.id}: forward → ${t.name} (${message.length} chars)`);
    void (async () => {
      this.setState('think');
      const ctx: ToolCtx = { ...this.deps.toolBase, utterance, userSaidYes: true, confirm: (w, target, own) => this.askConfirm(w, target, own) };
      const press = t.state === 'waiting' && (t.prompt?.kind === 'permission' || t.prompt?.kind === 'confirm') && isShortYes(message);
      const r = press
        ? await runTool({ id: `f${turn.id}`, name: 'approve', args: JSON.stringify({ terminal: t.name }) }, ctx)
        : await sendWords(t, message, ctx);
      if (this.turn !== turn) return;
      this.log(`[rem] turn ${turn.id}: forward → ${t.name}: ${r.result}`);
      if (r.ui?.card) this.deps.send({ type: 'rem:card', payload: r.ui.card });
      this.sayFallback(turn, ackLine(r.result, t.name));
      await this.finish(turn);
    })().catch((e) => this.log(`[rem] turn ${turn.id} crashed: ${(e as Error)?.message ?? e}`));
  }

  stop(): void {
    this.abort();
    this.setState('listen');
  }

  /**
   * He talks over her (hands-free, his own words): she stops, and her memory keeps
   * only what the phone had played — not the rest she never got to say.
   */
  interrupt(why: 'stop' | 'talk' = 'talk'): void {
    const t = this.turn ?? this.lastTurn;
    if (!t) return;
    // Cut during "Hmm, Moment." — he was not done: his next words join his sentence.
    this.carry = t.heard && !t.voiced && !t.acted ? { heard: t.heard, at: t.heardAt ?? this.nowMs(), stored: !!t.userStored } : null;
    if (t.voiced) this.cutAt = this.nowMs();
    const said = (t.texts ?? []).slice(0, this.played_ + 1).filter(Boolean).join(' ').trim();
    this.abort();
    this.lastTurn = null;
    if (said) {
      const line = `${said} …`;
      if (t.stored) this.deps.memory.amendLast('assistant', line);
      else this.deps.memory.add({ role: 'assistant', content: line });
    }
    this.deps.send({ type: 'rem:interrupt', payload: { turn: t.id } });
    this.log(`[rem] turn ${t.id} interrupted after ${this.played_ + 1} piece(s) (${why})`);
    // Like a person: "Mhm?" to a stop; "Oh – sorry, sag du." — and the next time soon after just "Ja? Sag."
    const sorry = this.nowMs() - this.sorryAt > SORRY_EVERY_MS;
    const kind: ClipKind = why === 'stop' ? 'what' : sorry ? 'sorry' : 'go_on';
    if (this.playClip(kind) && kind === 'sorry') this.sorryAt = this.nowMs();
    this.setState('listen');
  }

  /**
   * He pauses in a longer telling: maybe a "mhm", an "ah", a laugh — in her voice, never into
   * work commands, at most every 5 s, and only if he is still quiet when the choice is made.
   */
  async backchannel(partial: string, stillPaused: () => boolean): Promise<void> {
    if (!this.open_ || !this.deps.backchannel || !this.deps.clips || this.turn || this.bcBusy) return;
    if (this.nowMs() - this.bcAt < BACKCHANNEL_EVERY_MS) return;
    const find = (n: string) => this.deps.board.find(n);
    if (forwardIntent(partial, find) || showIntent(partial, find) || wantsVerbatim(partial)) return;
    this.bcBusy = true;
    try {
      const model = await this.deps.model();
      if (!model) return;
      const recent = this.deps.memory.load().slice(-2).map((m) => `${m.role === 'user' ? 'Kadir' : 'Rem'}: ${String(m.content).slice(0, 160)}`).join('\n');
      const kind = await this.deps.backchannel(model, recent, partial.slice(-400));
      if (kind === 'none' || !this.open_ || this.turn || !stillPaused()) return;
      if (this.playClip(kind)) this.bcAt = this.nowMs();
    } finally {
      this.bcBusy = false;
    }
  }

  /** All reaction clips to the phone, which keeps them ready (once per connection). */
  sendClips(): void {
    const lib = this.deps.clips;
    if (!lib) return;
    const clips = lib.all().flatMap((c) => { const a = lib.audio(c.id); return a ? [{ id: c.id, kind: c.kind, text: c.text, ms: c.ms, audio: a.toString('base64') }] : []; });
    if (clips.length) this.deps.send({ type: 'rem:clips', payload: { clips } });
  }

  /** A reaction while the room is open (he laughed over her words): after the piece that plays. */
  react(kind: ClipKind): boolean {
    if (!this.open_) return false;
    return this.playClip(kind, true);
  }

  private playClip(kind: ClipKind, after = false): boolean {
    const c = this.deps.clips?.pick(kind);
    if (!c) return false;
    this.deps.send({ type: 'rem:clip', payload: { id: c.id, text: c.text, ms: c.ms, ...(after ? { after } : {}) } });
    this.log(`[rem] clip ${kind} "${c.text}"${after ? ' (after the piece)' : ''}`);
    return true;
  }

  /** The phone started playing piece `seq` of the current turn. */
  played(seq: number): void {
    if (seq > this.played_) this.played_ = seq;
    const w = this.wake; this.wake = null; w?.();
  }

  confirm(id: string, ok: boolean): void {
    const f = this.confirms.get(id);
    if (f) { this.confirms.delete(id); f(ok); }
  }

  event(t: RemTerminal, prev: RemTermState): void {
    if (!this.open_) return;
    this.sendTerminals();
    if (!['done', 'waiting', 'asking'].includes(t.state)) return;
    if (this.deps.announce && !this.deps.announce()) return;
    if (t.state === 'done' && prev !== 'working') return;
    if (this.turn) { this.pendingEvents.push({ t, prev }); return; }
    this.announce(t);
  }

  // ── internals ──

  private setState(state: RemState): void { this.deps.send({ type: 'rem:state', payload: { state } }); }
  private sendTerminals(): void { this.deps.send({ type: 'rem:terminals', payload: { terminals: this.deps.board.list() } }); }

  private abort(): void {
    if (this.turn) { this.turn.ctl.abort(); this.turn = null; }
    for (const f of this.confirms.values()) f(false);
    this.confirms.clear();
    const w = this.wake; this.wake = null; w?.();
  }

  private newTurn(): Turn {
    this.abort();
    this.played_ = -1;
    const turn: Turn = { id: ++turnSeq, ctl: new AbortController(), seq: 0, chain: Promise.resolve(), urls: [], spokeAny: false, spoken: '' };
    this.turn = turn;
    this.lastTurn = turn;
    return turn;
  }

  private startTurn(text: string, fromUser: boolean, fallback?: string, voice = false): void {
    const turn = this.newTurn();
    turn.heardAt = this.nowMs();
    void this.runTurn(turn, text, fromUser, fallback, voice).catch((e) => this.log(`[rem] turn ${turn.id} crashed: ${(e as Error)?.message ?? e}`));
  }

  /** `fallback`: what Rem says when the model is off, fails or says nothing (announcements). */
  private async runTurn(turn: Turn, text: string, fromUser: boolean, fallback?: string, voice = false): Promise<void> {
    const live = () => this.turn === turn && !turn.ctl.signal.aborted;
    this.setState('think');
    if (fromUser && voice) {
      turn.heard = text;
      const timer = setTimeout(() => { if (live() && !turn.spokeAny && !turn.voiced && !turn.silent) this.filler(turn, text); }, FILLER_MS);
      timer.unref?.();
    }
    const model = await this.deps.model();
    if (!live()) return;
    if (!model) {
      this.log(`[rem] turn ${turn.id}: no model in LM Studio`);
      if (fallback) { this.sayFallback(turn, fallback); return this.finish(turn); }
      return this.sleep(turn);
    }
    // The phone hears the whole room: a sentence plainly for someone else gets no answer (field 05.12.).
    if (voice && this.deps.elsewhere && !/^\W*rem\b/i.test(text)) {
      const recent = this.deps.memory.load().slice(-2).map((m) => `${m.role === 'user' ? 'Kadir' : 'Rem'}: ${String(m.content).slice(0, 200)}`).join('\n');
      const other = await this.deps.elsewhere(model, recent, text);
      if (!live()) return;
      if (other) {
        this.log(`[rem] turn ${turn.id}: not meant for her (${text.length} chars) — silent`);
        turn.silent = true;
        // Judged wrong (06.12.: two of his sentences to her were lost): if he goes on, it joins.
        this.carry = { heard: text, at: this.nowMs(), stored: false, ttl: SILENT_CARRY_MS };
        return this.finish(turn);
      }
    }
    this.log(`[rem] turn ${turn.id} start (${fromUser ? `user, ${text.length} chars` : 'note'}, ${model})`);

    turn.heardAt ??= this.nowMs();
    let note = fromUser ? await this.showFirst(turn, text) : '';
    if (!live()) return;
    if (fromUser && this.offerNote && note !== 'done') { note = [note, this.offerNote].filter(Boolean).join('\n\n'); }
    this.offerNote = '';
    if (note === 'done') { if (fromUser) this.deps.memory.add({ role: 'user', content: text }); return this.finish(turn); }
    const user: ChatMsg = { role: 'user', content: text };
    const now = this.deps.now?.() ?? new Date();
    const cut = fromUser && this.nowMs() - this.cutAt < CUT_NOTE_MS;
    this.cutAt = 0;
    const messages: ChatMsg[] = [
      // Unchanged turn to turn: LM Studio reuses it (and the history after it) from its cache.
      { role: 'system', content: systemPrompt() },
      // An old "that terminal is gone" is stale by definition — fed back, the model repeats it.
      ...this.deps.memory.load().slice(-MODEL_HISTORY).filter((m) => !(m.role === 'assistant' && (claimsGone(String(m.content ?? '')) || claimsMachine(String(m.content ?? ''))))),
      // What changes (clocks, terminals, their latest state) goes last, in front of his words.
      { role: 'user', content: `${situation(now, this.deps.board.list(), (id) => this.deps.brief?.(id) ?? null)}\n\n${text}${note ? `\n\n${note}` : ''}${cut ? `\n\n${CUT_NOTE}` : ''}` },
    ];
    const previous = fromUser ? [...this.deps.memory.load()].reverse().find((m) => m.role === 'user')?.content ?? null : null;
    if (fromUser) { this.deps.memory.add(user); turn.userStored = true; }
    const ctx: ToolCtx = {
      ...this.deps.toolBase,
      utterance: fromUser ? text : '',
      userSaidYes: fromUser && YES_RE.test(text),
      confirm: (words, target, own) => this.askConfirm(words, target, own),
      focus: this.focusTerminal(),
      previous,
    };

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let said = '';
        const calls: ToolCall[] = [];
        // "That terminal is gone" without having looked, "I told him" without a tool:
        // never spoken, the rest of the round neither — the model is sent back.
        let guessed: 'gone' | 'did' | null = null;
        const say = (s0: string) => {
          if (fromUser && !turn.voiced && STILL_RE.test(s0.replace(/[[\]]/g, ''))) { turn.silent = true; return; }
          const s = turn.fillered && !turn.voiced ? s0.replace(LEAD_HM_RE, (m) => '').replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : s0;
          if (!guessed && !turn.toolsUsed && claimsGone(s)) guessed = 'gone';
          if (!guessed && !turn.acted && claimsAction(s)) guessed = 'did';
          if (!guessed) this.voice(turn, s);
        };
        // The answer's first words: a short first piece, so Rem starts speaking sooner.
        const ss = new SentenceStream({ eagerFirst: !turn.spokeAny && turn.seq === 0 });
        for await (const ev of this.deps.llm({ model, messages, tools: TOOL_SPECS, signal: turn.ctl.signal })) {
          if (!live()) return;
          if (ev.type === 'text') { said += ev.delta; for (const s of ss.push(ev.delta)) say(s); }
          else calls.push(...ev.calls);
        }
        if (!live()) return;
        for (const s of ss.flush()) say(s);
        if (guessed && !calls.length) {
          const names = this.deps.board.list().map((t) => t.name).join(', ');
          this.log(`[rem] turn ${turn.id}: ${guessed === 'gone' ? 'said a terminal is gone without looking' : 'claimed an action without a tool'} — sent back`);
          messages.push({ role: 'assistant', content: said });
          // Not a system message: chat templates (Qwen) reject one after the first.
          messages.push({ role: 'user', content: guessed === 'gone'
            ? `(Hinweis vom System, nicht vom Nutzer: Das stimmt nicht – kein Terminal ist weg. Offen und erreichbar sind: ${names || 'keine'}. Nimm das passende Werkzeug (send_words, screen, approve, choose …) mit dem ähnlichsten Namen, statt zu raten. Antworte dem Nutzer neu.)`
            : `(Hinweis vom System, nicht vom Nutzer: Du hast nichts gesendet oder gedrückt – das geht nur mit einem Werkzeug: tell (deine vollständige Anweisung), send_words (nur wörtlich, wenn er das will), approve oder choose. Ruf es jetzt auf, oder frag ihn, was genau raus soll. Offene Terminals: ${names || 'keine'}.)` });
          continue;
        }
        if (!calls.length) {
          if (turn.silent && !turn.voiced) {
            // Not meant for her: no answer, and the sentence leaves her memory again.
            this.log(`[rem] turn ${turn.id}: not meant for her — silent`);
            this.deps.memory.dropLast('user');
            if (turn.heard) this.carry = { heard: turn.heard, at: this.nowMs(), stored: false, ttl: SILENT_CARRY_MS };
            break;
          }
          if (said.trim()) this.remember(turn, said);
          break;
        }
        turn.toolsUsed = true;
        if (calls.some((c) => ACTION_TOOLS.has(c.name))) turn.acted = true;
        for (const c of calls) { const name = toolTerminal(c.args); const t = name ? this.deps.board.find(name) : null; if (t) turn.about = t; }
        this.log(`[rem] turn ${turn.id} tools: ${calls.map((c) => `${c.name}(${toolArg(c.args)})`).join(', ')}`);
        // Looking something up costs a whole model round: say so now instead of leaving silence.
        if (!turn.voiced && calls.some((c) => LOOKUP_TOOLS.has(c.name))) this.voice(turn, LOOKUP_FILLERS[turn.id % LOOKUP_FILLERS.length]);
        messages.push({ role: 'assistant', content: said, tool_calls: calls });
        for (const call of calls) {
          const r = await runTool(call, ctx);
          if (!live()) return;
          if (r.ui?.card) this.deps.send({ type: 'rem:card', payload: r.ui.card });
          if (r.ui?.panel) { this.deps.send({ type: 'rem:panel', payload: r.ui.panel }); turn.shown = true; }
          messages.push({ role: 'tool', content: r.result, tool_call_id: call.id });
        }
        // Already answered and only put something on screen: another round would just say it again.
        if (said.trim() && calls.every((c) => DISPLAY_TOOLS.has(c.name))) { this.remember(turn, said); break; }
      }
      if (fromUser && live() && !turn.voiced && !turn.silent) { this.log(`[rem] turn ${turn.id}: nothing to say — asking back`); this.voice(turn, NOTHING_HEARD); }
      if (!fromUser && fallback && live() && !turn.voiced) this.sayFallback(turn, fallback);
    } catch (e) {
      if (!live()) return;
      this.log(`[rem] turn ${turn.id} failed: ${(e as Error)?.message ?? e}`);
      if (fallback) { this.sayFallback(turn, fallback); return this.finish(turn); }
      if (e instanceof LlmOffline) return this.sleep(turn);
      this.deps.send({ type: 'rem:text', payload: { turn: turn.id, text: 'Da ist mir gerade etwas durcheinandergeraten.' } });
    }
    await this.finish(turn);
  }

  private log(line: string): void { this.deps.log?.(line); }

  private remember(turn: Turn, said: string): void {
    this.deps.memory.add({ role: 'assistant', content: said });
    turn.stored = true;
  }

  private sayFallback(turn: Turn, line: string): void {
    this.remember(turn, line);
    this.voice(turn, line);
  }

  private sleep(turn: Turn): void {
    this.setState('sleep');
    this.deps.send({ type: 'rem:text', payload: { turn: turn.id, text: 'Mein Kopf ist gerade aus – LM Studio läuft nicht.' } });
    if (this.turn === turn) this.turn = null;
  }

  /** Queue one sentence for the voice. */
  /** His sentence of a turn he cut during her thinking sound (merged with what he says next). */
  private carry: { heard: string; at: number; stored: boolean; ttl?: number } | null = null;
  /** When he last talked over her answer (the next answer may take that up: "Ja, klar …"). */
  private cutAt = 0;

  private fillerVoice = new Map<string, { audio: Buffer; ms: number; envelope: number[] }>();
  private fillerWarm: Promise<void> | null = null;
  private fillerN = 0;

  /** Voices the thinking sounds once (in the background, one after another). */
  private warmFillers(): void {
    if (this.fillerWarm) return;
    this.fillerWarm = (async () => {
      for (const f of [...FILLERS.ask, ...FILLERS.tell]) {
        if (this.fillerVoice.has(f)) continue;
        try { this.fillerVoice.set(f, await this.deps.synth(sayNumbers(f), { ref: this.deps.voice.ref, refText: this.deps.voice.refText, lang: 'german' })); }
        catch { this.fillerWarm = null; return; }   // no voice yet: tried again at the next open
      }
    })();
  }

  /** "Hmm, Moment." while the answer is still coming — like a person who heard and thinks. */
  private filler(turn: Turn, heard: string): void {
    const list = ASK_RE.test(heard) ? FILLERS.ask : FILLERS.tell;
    const text = list[this.fillerN++ % list.length];
    const out = this.fillerVoice.get(text);
    if (!out) return;
    turn.fillered = true;
    turn.chain = turn.chain.then(() => {
      if (this.turn !== turn || turn.voiced) return;
      const seq = turn.seq++;
      if (!turn.spokeAny) { turn.spokeAny = true; this.setState('speak'); }
      (turn.texts ??= [])[seq] = '';
      this.said.push({ at: this.nowMs(), text });
      this.deps.send({ type: 'rem:speech', payload: { turn: turn.id, seq, text, lang: 'german', audio: out.audio.toString('base64'), ms: out.ms, envelope: out.envelope, last: false } });
      if (turn.heardAt) this.log(`[rem] turn ${turn.id} filler "${text}" +${this.nowMs() - turn.heardAt} ms`);
    });
  }

  private voice(turn: Turn, sentence: string): void {
    turn.spoken += sentence + ' ';
    this.said.push({ at: this.nowMs(), text: sentence });
    // Stage directions: "*pause*" becomes silence, "*lacht*" disappears — never read out.
    for (const part of splitActions(sentence)) {
      // A real sound from her library (*lacht*, *stöhnt leise*) instead of a spoken "Haha…".
      if (part.kind && this.deps.clips?.has(part.kind)) { this.voiceClip(turn, part.kind); turn.voiced = true; continue; }
      const { speech, urls } = speakable(part.text);
      turn.urls.push(...urls);
      // Nothing to say: empty, or only the punctuation left around a removed link.
      if (!/[\p{L}\p{N}]/u.test(speech)) continue;
      // A pause only between pieces: at the very start Rem has just been quiet (thinking).
      let leadMs = turn.voiced ? part.pauseMs : 0;
      turn.voiced = true;
      // A Russian word inside a German sentence gets its own piece in the Russian voice.
      for (const run of langOf(speech) === 'russian' ? [{ text: speech, lang: 'russian' as const }] : langRuns(speech)) { this.voicePiece(turn, run.text, run.lang, leadMs); leadMs = 0; }
    }
  }

  /** A clip as a piece of her answer: in order with the spoken pieces, no voice rendering. */
  private voiceClip(turn: Turn, kind: ClipKind): void {
    turn.chain = turn.chain.then(async () => {
      if (this.turn !== turn) return;
      const seq = turn.seq;
      while (this.turn === turn && seq > this.played_ + LOOK_AHEAD) await new Promise<void>((r) => { this.wake = r; });
      if (this.turn !== turn) return;
      const c = this.deps.clips?.pick(kind);
      const audio = c ? this.deps.clips?.audio(c.id) : null;
      if (!c || !audio) return;
      if (!turn.spokeAny) { turn.spokeAny = true; this.setState('speak'); }
      (turn.texts ??= [])[seq] = c.text;
      this.deps.send({ type: 'rem:speech', payload: { turn: turn.id, seq, text: c.text, lang: 'german', audio: audio.toString('base64'), ms: c.ms, envelope: [], last: false } });
      turn.seq++;
      this.log(`[rem] turn ${turn.id} sound ${kind} (clip)`);
    });
  }

  private voicePiece(turn: Turn, speech: string, lang: 'german' | 'russian', leadMs = 0): void {
    turn.chain = turn.chain.then(async () => {
      if (this.turn !== turn) return;
      const seq = turn.seq;
      while (this.turn === turn && seq > this.played_ + LOOK_AHEAD) await new Promise<void>((r) => { this.wake = r; });
      if (this.turn !== turn) return;
      try {
        // The voice reads digits badly; the subtitle keeps them.
        const out = await this.deps.synth(lang === 'german' ? sayNumbers(speech) : speech, { ref: this.deps.voice.ref, refText: this.deps.voice.refText, lang, ...(leadMs ? { leadMs } : {}) });
        if (this.turn !== turn) return;
        if (!turn.spokeAny) {
          turn.spokeAny = true;
          this.setState('speak');
        }
        if (!turn.answerLogged) {
          turn.answerLogged = true;
          if (turn.heardAt) this.log(`[rem] turn ${turn.id} first words +${this.nowMs() - turn.heardAt} ms`);
        }
        (turn.texts ??= [])[seq] = speech;
        this.deps.send({ type: 'rem:speech', payload: { turn: turn.id, seq, text: speech, lang, audio: out.audio.toString('base64'), ms: out.ms, envelope: out.envelope, last: false } });
        turn.seq++;
      } catch {
        // No voice: the words still reach the user as a subtitle.
        if (this.turn === turn) this.deps.send({ type: 'rem:text', payload: { turn: turn.id, text: speech } });
      }
    });
  }

  private async finish(turn: Turn): Promise<void> {
    await turn.chain;
    if (this.turn !== turn) return;
    const urls = [...new Set(turn.urls)];
    if (urls.length) this.deps.send({ type: 'rem:sources', payload: { urls } });
    this.deps.send({ type: 'rem:speech', payload: { turn: turn.id, seq: turn.seq, text: '', lang: 'german', audio: '', ms: 0, envelope: [], last: true } });
    this.turn = null;
    this.offer = offerIn(turn.spoken) && turn.about ? { terminal: turn.about.id, at: this.nowMs() } : null;
    const offeredShow = SHOW_OFFER_RE.test(turn.spoken);
    const about = turn.about ?? this.focusTerminal();
    this.showOffer = offeredShow && about ? { terminal: about.id, at: this.nowMs() } : null;
    // "Ich zeig's dir" without a panel (field 05.12.): the server shows what she meant.
    if (!turn.shown && !offeredShow && claimsShow(turn.spoken) && about) {
      const r = await runTool({ id: `c${turn.id}`, name: 'screen', args: JSON.stringify({ terminal: about.name }) }, { ...this.deps.toolBase, utterance: '', userSaidYes: false, confirm: async () => false });
      if (r.ui?.panel) { this.deps.send({ type: 'rem:panel', payload: r.ui.panel }); turn.shown = true; this.log(`[rem] turn ${turn.id}: said she shows — opened ${about.name}`); }
    }
    this.setFocus(turn.about);
    this.log(`[rem] turn ${turn.id} done (${turn.seq} pieces)`);
    this.setState('listen');
    const next = this.pendingEvents.shift();
    if (next && this.open_) this.announce(next.t);
  }

  /**
   * Terminals changed: a card each right away, then Rem tells it in her own words —
   * what was done and whether the user has to answer, decide or test (the screen's
   * end rides along, so no lookup round). Field test 05.12.: a bare "X ist fertig."
   * made the user ask every time. The fixed line stays as the fallback.
   */
  private announce(first: RemTerminal): void {
    const byId = new Map<string, RemTerminal>();
    for (const t of [first, ...this.pendingEvents.splice(0).map((e) => e.t)]) byId.set(t.id, t);
    const list = [...byId.values()];
    for (const t of list) this.deps.send({ type: 'rem:card', payload: { id: `e${t.id}-${Date.now()}`, ...eventCard(t) } });
    this.log(`[rem] event ${list.map((t) => `${t.name} ${t.state}`).join(', ')}`);
    const fallback = list.map((t, i) => eventLine(t, i > 0)).join(' ');
    const turn = this.newTurn();
    if (list.length === 1) turn.about = list[0];
    void (async () => {
      const note = await this.eventNote(list);
      if (this.turn !== turn) return;
      await this.runTurn(turn, note, false, fallback);
    })().catch((e) => this.log(`[rem] turn ${turn.id} crashed: ${(e as Error)?.message ?? e}`));
  }

  private async eventNote(list: RemTerminal[]): Promise<string> {
    const parts = await Promise.all(list.map(async (t) => {
      const what = t.state === 'done' ? 'ist gerade fertig geworden'
        : t.state === 'waiting' ? `wartet auf eine Freigabe${t.prompt?.question ? `: „${t.prompt.question}“` : ''}`
        : `fragt${t.prompt?.question ? `: „${t.prompt.question}“` : ' etwas'}${t.prompt?.options?.length ? ` (Optionen: ${t.prompt.options.map((o, i) => `${i + 1}. ${o}`).join(', ')})` : ''}`;
      const view = await this.deps.toolBase.screen(t.id).catch(() => null);
      const rows = (view?.rows ?? []).map((r) => r.trimEnd()).filter((r) => r.trim()).slice(-NOTE_ROWS).join('\n').slice(-NOTE_CHARS);
      return `• ${t.name} ${what}.${rows ? `\nEnde des Bildschirms:\n${rows}` : t.line ? ` Zuletzt: ${t.line}` : ''}`;
    }));
    return `(Meldung, nicht vom Nutzer – sag es ihm von dir aus:\n${parts.join('\n')}\nFasse in 1–2 kurzen Sätzen zusammen, was erledigt wurde und ob er etwas antworten, entscheiden oder testen muss. Stellt das Terminal eine Frage, sag knapp, was gefragt wird, und biete an, seine Antwort weiterzuleiten. Wartet eine Freigabe, frag, ob du Ja drücken sollst.)`;
  }

  private nowMs(): number { return (this.deps.now?.() ?? new Date()).getTime(); }

  /** The user said yes to Rem's offer: press the waiting approval, or let her send what she offered. */
  private carryOut(t: RemTerminal, text: string): void {
    const press = t.state === 'waiting' && (t.prompt?.kind === 'permission' || t.prompt?.kind === 'confirm');
    if (!press) {
      // Not his "ja" itself (06.12.: a piece of his sentence went out): what she offered, in full.
      this.setFocus(t);
      this.offerNote = `(Vom System: Er hat Ja gesagt zu deinem Angebot für „${t.name}“. Führ es jetzt aus: tell an „${t.name}“ mit der vollständigen Anweisung, die du angeboten hast – mit allem, was er dazu gesagt hat, nicht nur sein „Ja“.)`;
      this.log(`[rem] yes to the offer → ${t.name}: she words it`);
      return this.startTurn(text, true);
    }
    const turn = this.newTurn();
    turn.about = t;
    this.deps.memory.add({ role: 'user', content: text });
    this.log(`[rem] turn ${turn.id}: yes to the offer → ${t.name}`);
    void (async () => {
      this.setState('think');
      const ctx: ToolCtx = { ...this.deps.toolBase, utterance: text, userSaidYes: true, confirm: (w, target, own) => this.askConfirm(w, target, own) };
      const r = await runTool({ id: `y${turn.id}`, name: 'approve', args: JSON.stringify({ terminal: t.name }) }, ctx);
      if (this.turn !== turn) return;
      if (r.ui?.card) this.deps.send({ type: 'rem:card', payload: r.ui.card });
      this.sayFallback(turn, ackLine(r.result, t.name));
      await this.finish(turn);
    })().catch((e) => this.log(`[rem] turn ${turn.id} crashed: ${(e as Error)?.message ?? e}`));
  }

  private askConfirm(text: string, target: RemTerminal, own = false): Promise<boolean> {
    const id = `k${++confirmSeq}`;
    this.setState('wait');
    // Her own wording needs reading time before it goes (3 s for his own words he knows).
    const secs = own ? Math.min(12, Math.max(5, Math.round(4 + text.length / 80))) : 3;
    this.deps.send({ type: 'rem:confirm', payload: { id, text, own, secs, target: { id: target.id, name: target.name, device: target.device } } });
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { this.confirms.delete(id); resolve(false); }, CONFIRM_TIMEOUT_MS + secs * 1000);
      this.confirms.set(id, (ok) => { clearTimeout(timer); resolve(ok); });
    });
  }
}

/** A tool call's terminal (or first argument) for the log line. */
function toolArg(args: string): string {
  try { const a = JSON.parse(args || '{}') as Record<string, unknown>; return String(a.terminal ?? a.kind ?? Object.values(a)[0] ?? '').slice(0, 40); } catch { return '?'; }
}

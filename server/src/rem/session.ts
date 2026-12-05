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
import { LlmOffline, type ChatMsg, type LlmEvent, type ToolCall, type ToolSpec } from './llm';
import type { RemMemory } from './memory';
import { systemPrompt } from './persona';
import type { RemTerminal, RemTermState, TerminalBoard } from './terminals';
import { langOf, langRuns, sayNumbers, SentenceStream, speakable, splitActions } from './text';
import { runTool, TOOL_SPECS, type RemCard, type RemPanel, type ToolCtx } from './tools';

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
  | { type: 'rem:confirm'; payload: { id: string; text: string; target: { id: string; name: string; device: string } } };

export interface RemDeps {
  send(msg: RemOut): void;
  model(): Promise<string | null>;
  llm(req: { model: string; messages: ChatMsg[]; tools: ToolSpec[]; signal: AbortSignal }): AsyncIterable<LlmEvent>;
  synth(text: string, opts: { ref?: string; refText?: string; lang?: 'german' | 'russian'; leadMs?: number }): Promise<{ audio: Buffer; ms: number; envelope: number[] }>;
  voice: { ref: string; refText: string };
  board: TerminalBoard;
  memory: RemMemory;
  toolBase: Omit<ToolCtx, 'utterance' | 'userSaidYes' | 'confirm'>;
  now?: () => Date;
  /** Server log (the user cannot see it; it is how a failure on the phone gets found). */
  log?: (line: string) => void;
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
}

let turnSeq = 0;
let confirmSeq = 0;

export class RemSession {
  private open_ = false;
  private turn: Turn | null = null;
  private played_ = -1;
  private wake: (() => void) | null = null;
  private pendingEvents: Array<{ t: RemTerminal; prev: RemTermState }> = [];
  private confirms = new Map<string, (ok: boolean) => void>();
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
    if (greet) this.startTurn('(Der Nutzer hat gerade den Raum geöffnet. Begrüß ihn kurz und sag, was bei den Terminals anliegt.)', false);
  }

  close(): void {
    this.open_ = false;
    this.abort();
    this.pendingEvents = [];
  }

  dispose(): void { this.close(); this.offBoard(); }

  /** What the user said (dictation) or typed. */
  hear(text: string): void {
    const t = text.trim();
    if (!t) return;
    this.startTurn(t, true);
  }

  stop(): void {
    this.abort();
    this.setState('listen');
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
    const turn: Turn = { id: ++turnSeq, ctl: new AbortController(), seq: 0, chain: Promise.resolve(), urls: [], spokeAny: false };
    this.turn = turn;
    return turn;
  }

  private startTurn(text: string, fromUser: boolean): void {
    const turn = this.newTurn();
    void this.runTurn(turn, text, fromUser).catch((e) => this.log(`[rem] turn ${turn.id} crashed: ${(e as Error)?.message ?? e}`));
  }

  private async runTurn(turn: Turn, text: string, fromUser: boolean): Promise<void> {
    const live = () => this.turn === turn && !turn.ctl.signal.aborted;
    this.setState('think');
    const model = await this.deps.model();
    if (!live()) return;
    if (!model) { this.log(`[rem] turn ${turn.id}: no model in LM Studio`); return this.sleep(turn); }
    this.log(`[rem] turn ${turn.id} start (${fromUser ? `user, ${text.length} chars` : 'note'}, ${model})`);

    const user: ChatMsg = { role: 'user', content: text };
    const messages: ChatMsg[] = [
      { role: 'system', content: systemPrompt(this.deps.now?.() ?? new Date(), this.deps.board.list()) },
      ...this.deps.memory.load(),
      user,
    ];
    if (fromUser) this.deps.memory.add(user);
    const ctx: ToolCtx = {
      ...this.deps.toolBase,
      utterance: fromUser ? text : '',
      userSaidYes: fromUser && YES_RE.test(text),
      confirm: (words, target) => this.askConfirm(words, target),
    };

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let said = '';
        const calls: ToolCall[] = [];
        // The answer's first words: a short first piece, so Rem starts speaking sooner.
        const ss = new SentenceStream({ eagerFirst: !turn.spokeAny && turn.seq === 0 });
        for await (const ev of this.deps.llm({ model, messages, tools: TOOL_SPECS, signal: turn.ctl.signal })) {
          if (!live()) return;
          if (ev.type === 'text') { said += ev.delta; for (const s of ss.push(ev.delta)) this.voice(turn, s); }
          else calls.push(...ev.calls);
        }
        if (!live()) return;
        for (const s of ss.flush()) this.voice(turn, s);
        if (!calls.length) { if (said.trim()) this.deps.memory.add({ role: 'assistant', content: said }); break; }
        this.log(`[rem] turn ${turn.id} tools: ${calls.map((c) => `${c.name}(${toolArg(c.args)})`).join(', ')}`);
        // Looking something up costs a whole model round: say so now instead of leaving silence.
        if (!turn.voiced && calls.some((c) => LOOKUP_TOOLS.has(c.name))) this.voice(turn, LOOKUP_FILLERS[turn.id % LOOKUP_FILLERS.length]);
        messages.push({ role: 'assistant', content: said, tool_calls: calls });
        for (const call of calls) {
          const r = await runTool(call, ctx);
          if (!live()) return;
          if (r.ui?.card) this.deps.send({ type: 'rem:card', payload: r.ui.card });
          if (r.ui?.panel) this.deps.send({ type: 'rem:panel', payload: r.ui.panel });
          messages.push({ role: 'tool', content: r.result, tool_call_id: call.id });
        }
        // Already answered and only put something on screen: another round would just say it again.
        if (said.trim() && calls.every((c) => DISPLAY_TOOLS.has(c.name))) { this.deps.memory.add({ role: 'assistant', content: said }); break; }
      }
      if (fromUser && live() && !turn.voiced) { this.log(`[rem] turn ${turn.id}: nothing to say — asking back`); this.voice(turn, NOTHING_HEARD); }
    } catch (e) {
      if (!live()) return;
      this.log(`[rem] turn ${turn.id} failed: ${(e as Error)?.message ?? e}`);
      if (e instanceof LlmOffline) return this.sleep(turn);
      this.deps.send({ type: 'rem:text', payload: { turn: turn.id, text: 'Da ist mir gerade etwas durcheinandergeraten.' } });
    }
    await this.finish(turn);
  }

  private log(line: string): void { this.deps.log?.(line); }

  private sleep(turn: Turn): void {
    this.setState('sleep');
    this.deps.send({ type: 'rem:text', payload: { turn: turn.id, text: 'Mein Kopf ist gerade aus – LM Studio läuft nicht.' } });
    if (this.turn === turn) this.turn = null;
  }

  /** Queue one sentence for the voice. */
  private voice(turn: Turn, sentence: string): void {
    // Stage directions: "*pause*" becomes silence, "*lacht*" disappears — never read out.
    for (const part of splitActions(sentence)) {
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
        if (!turn.spokeAny) { turn.spokeAny = true; this.setState('speak'); }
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
    this.log(`[rem] turn ${turn.id} done (${turn.seq} pieces)`);
    this.setState('listen');
    const next = this.pendingEvents.shift();
    if (next && this.open_) this.announce(next.t);
  }

  /** A terminal changed: card + one short sentence, no model involved. */
  private announce(t: RemTerminal): void {
    let line = '';
    let card: Omit<RemCard, 'id'>;
    const base = { terminal: t.id, name: t.name, device: t.device };
    if (t.state === 'done') {
      line = `${t.name} ist fertig.`;
      card = { ...base, tag: 'fertig', tagKind: 'ok', body: t.line };
    } else if (t.state === 'waiting') {
      line = `${t.name} wartet auf eine Freigabe. Soll ich Ja drücken?`;
      card = { ...base, tag: 'wartet', tagKind: 'wait', body: t.prompt?.question ?? '', options: t.prompt?.options };
    } else {
      const q = (t.prompt?.question ?? '').slice(0, 120);
      line = q ? `${t.name} fragt: ${q}` : `${t.name} hat eine Frage an dich.`;
      card = { ...base, tag: 'fragt', tagKind: 'ask', body: q, options: t.prompt?.options };
    }
    this.deps.send({ type: 'rem:card', payload: { id: `e${t.id}-${Date.now()}`, ...card } });
    this.deps.memory.add({ role: 'assistant', content: line });
    const turn = this.newTurn();
    this.voice(turn, line);
    for (const rest of this.pendingEvents.splice(0)) this.voice(turn, rest.t.state === 'done' ? `${rest.t.name} ist auch fertig.` : `Und ${rest.t.name} braucht dich.`);
    void this.finish(turn);
  }

  private askConfirm(text: string, target: RemTerminal): Promise<boolean> {
    const id = `k${++confirmSeq}`;
    this.setState('wait');
    this.deps.send({ type: 'rem:confirm', payload: { id, text, target: { id: target.id, name: target.name, device: target.device } } });
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { this.confirms.delete(id); resolve(false); }, CONFIRM_TIMEOUT_MS);
      this.confirms.set(id, (ok) => { clearTimeout(timer); resolve(ok); });
    });
  }
}

/** A tool call's terminal (or first argument) for the log line. */
function toolArg(args: string): string {
  try { const a = JSON.parse(args || '{}') as Record<string, unknown>; return String(a.terminal ?? a.kind ?? Object.values(a)[0] ?? '').slice(0, 40); } catch { return '?'; }
}

/**
 * Rem's ears on the Mac. The phone only streams its microphone (the dictation
 * upload with "rem-…" ids); here Silero rates every 32 ms, the turn detector
 * decides when the user starts and stops, and Whisper writes along while he
 * speaks (`rem:partial`). The finished utterance goes to the session once.
 *
 * Two modes per recording:
 * - free: the room listens hands-free — a pause ends the utterance.
 * - ptt:  held to talk — only releasing (dictation:end) ends it; pauses to think
 *         are fine. Apps up to v1.163.2 send no mode: they cut by themselves,
 *         so their recordings are treated like a hold.
 */
import type { PcmStream } from '../audio/adts-pcm';
import { createTurns, type TurnEvent } from './turns';
import { EchoGate } from './echo';
import { echoOf, overlapKind } from './text';

import { type VoiceId, NOT_HIM, HIM, LEARN, MIN_VOICE_SECS } from './voiceid';
export interface ListenerDeps {
  openPcm(): PcmStream;
  /** Null or failing: listening falls back to loudness (logged once). */
  vad: { probs(stream: string, pcm: Float32Array): Promise<number[]>; reset(stream: string): void } | null;
  transcribe(samples: Float32Array): Promise<string>;
  /** The dictionary: known mishearings corrected. */
  fix(text: string): string;
  send(m: { type: string; payload: Record<string, unknown> }): void;
  /** One finished utterance, worth answering. */
  heard(text: string): void;
  log(m: string): void;
  now(): number;
  /** What her voice is saying right now on the phone (null = quiet): her echo is not his speech. */
  speaking?(): string | null;
  /** Her words of the last ~2.5 s, also after she went quiet: audio is rated late, her echo may still come. */
  recent?(): string | null;
  /** He talks over her with real words ('talk') or a stop word ('stop'): she stops and reacts. */
  interrupt?(why?: 'stop' | 'talk'): void;
  /** Someone speaks over her: her voice goes quieter at once (on) — back to full when it was nothing (off). */
  duck?(on: boolean): void;
  /** He laughed over her words: she laughs along briefly and goes on. */
  react?(kind: 'laugh'): void;
  /** A pause inside a longer telling of his (hands-free, not over her voice): room for her "mhm". */
  pause?(text: string, spokeMs: number): void;
  /** His voice: how much an utterance sounds like him (null: unknown). Hands-free only. */
  voice?: VoiceId | null;
  /** Measures her echo per answer; interrupting only once it is armed (spec). */
  gate?: { readonly armed: boolean; feed(probs: number[], speaking: boolean): string | null; echo(): void; skip(): void };
}

type Mode = 'free' | 'ptt';
type Msg = { type?: unknown; payload?: unknown };

const RATE = 16000;
const FRAME = 512;
/** A new live text at most this often (each costs one or two short Whisper runs). */
const PARTIAL_MS = 500;
/** Inner pause that freezes the text before it (not transcribed again). */
const FREEZE_PAUSE_FRAMES = Math.ceil(350 / 32);
const SPEECH_PROB = 0.5;
/** Her "mhm" only into a telling of at least this much speech (not into short commands). */
const BACKCHANNEL_AFTER_SECS = 4;
const SILENCE_PROB = 0.35;
/** Less audio than this is not worth a Whisper run. */
const MIN_SAMPLES = 0.3 * RATE;
/** Less speech than this is a cough, a click, a word from the next table. */
const MIN_SPEECH_SECS = 0.4;
/** What Whisper writes on noise (trained on subtitled video). */
const JUNK_RE = /untertitel|vielen dank fürs zuschauen|bis zum nächsten mal|copyright|♪/i;
const MAX_BYTES = 8 * 1024 * 1024;
/** A piece with less speech than this is not transcribed at all (Whisper fills silence with "Vielen Dank."). */
const MIN_SPAN_SPEECH_SECS = 0.15;
/** Of a silence, Whisper gets this much at each edge — on long silence it invents text ("Vielen Dank."). */
const KEEP_EDGE_FRAMES = 5;
/** The loudness fallback learns the room from the last 8 s. */
const ENERGY_FRAMES = 250;
/** After a hold is released the last bytes may still be on the way; then it ends with what is there. */
const PTT_GRACE_MS = 2000;
/** Finished recordings answer a late resume for this long. */
const DONE_TTL_MS = 2 * 60_000;

interface Utt {
  n: number;
  /** First sample of the utterance (with padding). */
  from: number;
  /** Text up to `fixedTo` is final; only what follows is transcribed again. */
  fixed: string;
  fixedTo: number;
  partials: number;
  lastPartialAt: number;
  lastSent: string;
  /** The last live text's tail: what [tailFrom, tailTo) said — the final when nothing came after. */
  tail: { from: number; to: number; text: string } | null;
  /** Started while her voice played (its words then): echo or an interruption — decided on its words. */
  over?: string;
  /** Started over her voice before the echo gate was armed: never shown, never answered (spec gate). */
  probe?: boolean;
  /** Her words just before it started: an echo of them is not his utterance. */
  echoRef?: string;
  /** He interrupted her with this utterance. */
  cut?: boolean;
  /** Her voice was made quieter for it (released when it turns out to be nothing). */
  ducked?: boolean;
  /** She already laughed along with it. */
  laughed?: boolean;
  /** First silent frame of the pause already reported (one event per pause). */
  pauseFrame?: number;
}

interface Rec {
  id: string;
  mode: Mode;
  pcm: PcmStream;
  received: number;
  endTotal: number | null;
  status: 'receiving' | 'processing' | 'done';
  /** Samples already rated (whole frames). */
  vadAt: number;
  probs: number[];
  energy: number[];
  turns: ReturnType<typeof createTurns>;
  utt: Utt | null;
  /** Text of the last kept utterance: the old app's dictation:result. */
  text: string;
  work: Promise<void>;
  passQueued: boolean;
  pttTimer: NodeJS.Timeout | null;
  doneAt: number;
  /** Cancelled (muted, minimized): a pass still running must not answer any more. */
  cancelled?: boolean;
}

export class RemListener {
  private recs = new Map<string, Rec>();
  private uttSeq = 0;
  private vadDown = false;
  private gate: NonNullable<ListenerDeps['gate']>;
  /** "Start during her voice ignored" is logged once per answer. */
  private ignoredLogged = false;

  constructor(private deps: ListenerDeps) {
    this.gate = deps.gate ?? new EchoGate();
  }

  private herVoice(): string | null { return this.deps.speaking?.() ?? null; }

  /** True when the message was Rem's microphone (handled here). */
  handle(msg: Msg): boolean {
    const type = typeof msg.type === 'string' ? msg.type : '';
    const p = (msg.payload ?? {}) as Record<string, unknown>;
    const id = typeof p.id === 'string' ? p.id : '';
    if (type === 'rem:ptt_end') { if (id.startsWith('rem-')) this.pttEnd(id); return true; }
    if (!type.startsWith('dictation:') || !id.startsWith('rem-')) return false;
    switch (type) {
      case 'dictation:start': this.start(id, p.mode === 'free' ? 'free' : 'ptt'); break;
      case 'dictation:chunk': {
        if (typeof p.offset !== 'number' || !Number.isInteger(p.offset) || p.offset < 0 || typeof p.data !== 'string') break;
        this.chunk(id, p.offset, Buffer.from(p.data, 'base64'));
        break;
      }
      case 'dictation:end':
        if (typeof p.totalBytes === 'number' && Number.isInteger(p.totalBytes) && p.totalBytes >= 0) this.end(id, p.totalBytes);
        break;
      case 'dictation:cancel': this.drop(id); break;
      case 'dictation:resume': {
        const r = this.recs.get(id);
        if (r) this.sendState(r); else this.out('dictation:state', { id, status: 'unknown', bytes: 0 });
        break;
      }
      default: break;
    }
    return true;
  }

  /** Resolves once every queued pass and transcription is through (tests, shutdown). */
  async idle(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const works = [...this.recs.values()].map((r) => r.work);
      await Promise.all(works);
      if ([...this.recs.values()].every((r, k) => r.work === works[k] && !r.passQueued)) return;
    }
  }

  dispose(): void {
    for (const id of [...this.recs.keys()]) this.drop(id);
  }

  // ── upload (same contract as the dictation manager: ack, state, result) ──

  private start(id: string, mode: Mode): void {
    this.sweep();
    let r = this.recs.get(id);
    if (!r) {
      r = {
        id, mode, pcm: this.deps.openPcm(), received: 0, endTotal: null, status: 'receiving',
        vadAt: 0, probs: [], energy: [],
        turns: mode === 'ptt' ? createTurns({ endMs: Infinity, unfinishedMs: Infinity }) : createTurns(),
        utt: null, text: '', work: Promise.resolve(), passQueued: false, pttTimer: null, doneAt: 0,
      };
      this.recs.set(id, r);
      this.deps.log(`[rem] ears: ${id} started (${mode})`);
    }
    this.out('dictation:ack', { id, bytes: r.received });
  }

  private chunk(id: string, offset: number, data: Buffer): void {
    const r = this.recs.get(id);
    if (!r) { this.out('dictation:state', { id, status: 'unknown', bytes: 0 }); return; }
    if (offset + data.length > MAX_BYTES) { this.out('dictation:error', { id, message: 'Aufnahme zu groß' }); this.drop(id); return; }
    if (r.status === 'receiving' && offset <= r.received && offset + data.length > r.received) {
      const tail = data.subarray(r.received - offset);
      r.pcm.push(tail);
      r.received += tail.length;
    }
    this.out('dictation:ack', { id, bytes: r.received });
    if (r.status !== 'receiving') return;
    // A gap: a chunk got lost on the way — the phone re-positions on `state`.
    if (offset > r.received) { this.sendState(r); return; }
    if (r.endTotal !== null && r.received >= r.endTotal) this.complete(r);
    else this.schedule(r);
  }

  private end(id: string, total: number): void {
    const r = this.recs.get(id);
    if (!r) { this.out('dictation:state', { id, status: 'unknown', bytes: 0 }); return; }
    if (r.status !== 'receiving') { this.sendState(r); return; }
    r.endTotal = total;
    if (r.received < total) { this.sendState(r); return; }   // the phone resends from here
    this.complete(r);
  }

  private pttEnd(id: string): void {
    const r = this.recs.get(id);
    if (!r || r.status !== 'receiving' || r.pttTimer) return;
    r.pttTimer = setTimeout(() => { r.pttTimer = null; if (r.status === 'receiving') this.complete(r); }, PTT_GRACE_MS);
    r.pttTimer.unref?.();
  }

  private drop(id: string): void {
    const r = this.recs.get(id);
    if (!r) return;
    if (r.pttTimer) clearTimeout(r.pttTimer);
    if (!r.cancelled && r.status !== 'done') this.deps.log(`[rem] ears: ${id} cancelled (${r.received} bytes)`);
    r.cancelled = true;
    r.pcm.release();
    this.deps.vad?.reset(id);
    this.recs.delete(id);
  }

  private sweep(): void {
    const now = this.deps.now();
    for (const [id, r] of this.recs) if (r.status === 'done' && now - r.doneAt > DONE_TTL_MS) this.recs.delete(id);
  }

  private sendState(r: Rec): void {
    this.out('dictation:state', { id: r.id, status: r.status, bytes: r.received, ...(r.status === 'done' ? { text: r.text } : {}) });
  }

  private out(type: string, payload: Record<string, unknown>): void { this.deps.send({ type, payload }); }

  // ── listening ──

  private schedule(r: Rec): void {
    if (r.passQueued) return;
    r.passQueued = true;
    r.work = r.work.then(async () => { r.passQueued = false; await this.pass(r); }).catch((e) => this.deps.log(`[rem] listen pass failed: ${(e as Error)?.message ?? e}`));
  }

  /** The whole upload is in: rate the rest, end what is open, answer the phone. */
  private complete(r: Rec): void {
    r.status = 'processing';
    if (r.pttTimer) { clearTimeout(r.pttTimer); r.pttTimer = null; }
    r.work = r.work.then(async () => {
      // Released: straight to the final text — a live text now would only make him wait.
      const s = await this.pass(r, false);
      if (r.mode === 'free' && r.utt) {
        // Hands-free: the phone ends the stream when Rem speaks without echo cancelling (or a hold takes over).
        // What began since is a fragment — answering it would replace the answer to his whole sentence.
        const u = r.utt; r.utt = null;
        this.deps.log(`[rem] dropped utterance ${u.n} (open when the recording ended)`);
        if (!u.probe) this.out('rem:partial', { utt: u.n, text: '', final: true });
      }
      for (const ev of r.turns.endNow(r.vadAt / (RATE / 1000))) await this.onTurn(r, ev, s);
      r.status = 'done';
      r.doneAt = this.deps.now();
      this.deps.log(`[rem] ears: ${r.id} ended (${r.received} bytes, ${(r.vadAt / RATE).toFixed(1)}s rated)`);
      this.out('dictation:result', { id: r.id, text: r.text });
      r.pcm.release();
      this.deps.vad?.reset(r.id);
    }).catch((e) => this.deps.log(`[rem] listen end failed: ${(e as Error)?.message ?? e}`));
  }

  /** Rates the new audio, acts on starts and ends, refreshes the live text. */
  private async pass(r: Rec, live = true): Promise<Float32Array> {
    const s = await r.pcm.samples();
    const upto = Math.floor(s.length / FRAME) * FRAME;
    if (upto > r.vadAt) {
      const atMs = r.vadAt / (RATE / 1000);
      const probs = await this.rate(r, s.subarray(r.vadAt, upto));
      r.vadAt = upto;
      r.probs.push(...probs);
      if (r.mode === 'free') {
        const said = this.herVoice();
        const line = this.gate.feed(probs, said !== null);
        if (line) this.deps.log(line);
        if (said === null) this.ignoredLogged = false;
      }
      for (const ev of r.turns.feed(probs, atMs)) await this.onTurn(r, ev, s);
    }
    if (live && r.utt && this.deps.now() - r.utt.lastPartialAt >= PARTIAL_MS) await this.partial(r, r.utt, s);
    if (live && r.utt) this.checkPause(r, r.utt);
    return s;
  }

  /** Silent frames at the end of what was rated (his current pause). */
  private trailingSilence(r: Rec): number {
    let n = 0;
    for (let f = r.probs.length - 1; f >= 0 && r.probs[f] < SILENCE_PROB; f--) n++;
    return n;
  }

  /** In a longer telling of his, a pause of ≥ 350 ms: her chance for a "mhm" (once per pause). */
  private checkPause(r: Rec, u: Utt): void {
    if (!this.deps.pause || r.mode !== 'free' || u.over !== undefined || u.probe) return;
    const quiet = this.trailingSilence(r);
    if (quiet < FREEZE_PAUSE_FRAMES) return;
    const at = r.probs.length - quiet;
    if (u.pauseFrame === at) return;
    const spoke = this.speechSecs(r, u.from, r.vadAt);
    if (spoke < BACKCHANNEL_AFTER_SECS) return;
    const text = join(u.fixed, u.tail?.text ?? '');
    if (!text || JUNK_RE.test(text)) return;
    u.pauseFrame = at;
    this.deps.pause(text, Math.round(spoke * 1000));
  }

  /** He is in a pause mid-sentence right now (a backchannel may still play). */
  paused(): boolean {
    for (const r of this.recs.values()) if (r.utt && r.mode === 'free' && this.trailingSilence(r) >= FREEZE_PAUSE_FRAMES) return true;
    return false;
  }

  private async rate(r: Rec, pcm: Float32Array): Promise<number[]> {
    if (this.deps.vad && !this.vadDown) {
      try { return await this.deps.vad.probs(r.id, pcm); } catch (e) {
        this.vadDown = true;
        this.deps.log(`[rem] speech detector down (${(e as Error)?.message ?? e}) — listening by loudness`);
      }
    }
    return this.loudness(r, pcm);
  }

  /** Without Silero: frame loudness against the room's floor (20th percentile), as a probability. */
  private loudness(r: Rec, pcm: Float32Array): number[] {
    const out: number[] = [];
    for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
      let sum = 0;
      for (let k = i; k < i + FRAME; k++) sum += pcm[k] * pcm[k];
      const db = 10 * Math.log10(sum / FRAME + 1e-12);
      r.energy.push(db);
      if (r.energy.length > ENERGY_FRAMES) r.energy.shift();
      const floor = [...r.energy].sort((a, b) => a - b)[Math.floor(r.energy.length * 0.2)];
      out.push(db > floor + 12 ? 0.9 : db > floor + 6 ? 0.4 : 0.1);
    }
    return out;
  }

  private async onTurn(r: Rec, ev: TurnEvent, s: Float32Array): Promise<void> {
    if (r.cancelled) return;
    if (ev.type === 'start') {
      const now = this.deps.now();
      const from = Math.round(ev.fromMs * (RATE / 1000));
      // Hands-free while her voice plays (or just played): her echo, or him talking over her.
      const said = r.mode === 'free' ? this.herVoice() : null;
      const recent = r.mode === 'free' && said === null ? this.deps.recent?.() ?? null : null;
      // Not measured clean on this phone yet: nothing during her voice counts (spec gate) —
      // it is still transcribed, quietly, to learn whether it was her echo.
      const probe = said !== null && !this.gate.armed;
      if (probe && !this.ignoredLogged) { this.ignoredLogged = true; this.deps.log('[rem] start during her voice not answered (echo gate not armed)'); }
      r.utt = {
        n: ++this.uttSeq, from, fixed: '', fixedTo: from, partials: 0, lastPartialAt: now, lastSent: '', tail: null,
        ...(said !== null ? { over: said } : {}), ...(probe ? { probe } : {}), ...(recent ? { echoRef: recent } : {}),
      };
      if (probe) return;
      // Over her voice: quieter at once, like a person who hears someone start — the words decide next.
      if (said !== null && this.deps.duck) { r.utt.ducked = true; this.deps.duck(true); this.deps.log(`[rem] duck for utterance ${r.utt.n}`); }
      this.out('rem:speech_started', { utt: r.utt.n });
      return;
    }
    const u = r.utt;
    if (!u) return;
    r.utt = null;
    if (!u.probe) this.out('rem:speech_stopped', { utt: u.n });
    const t0 = this.deps.now();
    const end = Math.min(Math.round(ev.atMs * (RATE / 1000)), s.length);
    // Nothing said since the last live text: it already is the final (no Whisper run, no wait).
    const reuse = u.tail && u.tail.from === u.fixedTo && this.silentFrom(r, u.tail.to, end);
    const tail = reuse ? u.tail!.text : await this.span(r, s, u.fixedTo, end);
    if (r.cancelled) return;
    const text = join(u.fixed, tail);
    const speech = this.speechSecs(r, u.from, end);
    const why = speech < MIN_SPEECH_SECS ? 'too short' : !/\p{L}/u.test(text) ? 'no words' : JUNK_RE.test(text) ? 'noise text' : '';
    if (why) {
      this.release(u);
      this.deps.log(`[rem] dropped utterance ${u.n} (${why}, speech ${speech.toFixed(1)}s, end by ${ev.by})`);
      this.out('rem:partial', { utt: u.n, text: '', final: true });
      return;
    }
    // Not his voice (colleagues, TV, people nearby): not answered, never cuts her.
    const voice = r.mode === 'free' ? await this.voiceScore(r, s, u.from, end) : null;
    if (r.cancelled) return;
    if (voice !== null && voice < NOT_HIM) {
      this.release(u);
      this.deps.log(`[rem] utterance ${u.n}: not his voice (${voice.toFixed(2)}, ${text.length} chars) — dropped`);
      this.out('rem:partial', { utt: u.n, text: '', final: true });
      return;
    }
    if (this.isEcho(u, text)) { this.dropEcho(r, u, 'end'); return; }
    // Over her voice with the echo gate unarmed: only his own voice counts (her echo is not him).
    if (u.probe && !(voice !== null && voice >= HIM)) {
      this.gate.skip();
      this.deps.log(`[rem] utterance ${u.n} over her voice not answered (echo gate not armed${voice !== null ? `, voice ${voice.toFixed(2)}` : ''})`);
      return;
    }
    if (voice !== null && voice >= LEARN) this.deps.voice?.learn(this.speechOnly(r, s, u.from, end));
    if (u.over !== undefined && !u.cut && this.herVoice() !== null) {
      const kind = overlapKind(text);
      // "Mhm", "ja", a laugh while she still talks: listening along, not a turn — she goes on.
      if (kind === 'ack' || kind === 'laugh') {
        this.release(u);
        if (kind === 'laugh' && !u.laughed) { u.laughed = true; this.deps.react?.('laugh'); }
        this.deps.log(`[rem] utterance ${u.n}: backchannel over her voice (${kind}) — she goes on`);
        this.out('rem:partial', { utt: u.n, text: '', final: true });
        return;
      }
      if (voice === null || voice >= HIM) this.cutHer(u, text, kind === 'stop' ? 'stop' : 'talk');
    }
    // Already quiet (or not clearly him): nothing to cut off — just his turn.
    this.release(u);
    r.text = text;
    this.out('rem:partial', { utt: u.n, text, final: true });
    this.deps.log(`[rem] heard ${text.length} chars (speech ${speech.toFixed(1)}s, end by ${ev.by}, partials ${u.partials}, final +${this.deps.now() - t0}ms${voice !== null ? `, voice ${voice.toFixed(2)}` : ''})`);
    this.deps.heard(text);
  }

  /** How much this stretch sounds like him (null: no voice id, too little speech, or it failed). */
  private async voiceScore(r: Rec, s: Float32Array, from: number, to: number): Promise<number | null> {
    if (!this.deps.voice || this.speechSecs(r, from, to) < MIN_VOICE_SECS) return null;
    return this.deps.voice.score(this.speechOnly(r, s, from, to)).catch(() => null);
  }

  /** Live text: freeze what lies before the last inner pause, transcribe the rest again. */
  private async partial(r: Rec, u: Utt, s: Float32Array): Promise<void> {
    u.lastPartialAt = this.deps.now();
    const end = Math.min(r.vadAt, s.length);
    const cut = this.pauseCut(r, u.fixedTo, end);
    if (cut !== null && cut - u.fixedTo >= MIN_SAMPLES) {
      u.fixed = join(u.fixed, await this.span(r, s, u.fixedTo, cut));
      u.fixedTo = cut;
    }
    const tail = await this.span(r, s, u.fixedTo, end);
    u.tail = { from: u.fixedTo, to: end, text: tail };
    if (r.utt !== u || r.cancelled) return;   // ended meanwhile: the final says it
    const text = join(u.fixed, tail);
    if (text && this.isEcho(u, text)) { this.dropEcho(r, u, 'live'); return; }
    // Over her voice: his own voice may cut her — also before the echo gate is armed.
    const twoWords = text.split(/\s+/).filter(Boolean).length >= 2;
    const over = u.over !== undefined && !u.cut && twoWords && this.herVoice() !== null;
    const voice = over ? await this.voiceScore(r, s, u.from, end) : null;
    if (r.utt !== u || r.cancelled) return;
    if (u.probe) {
      if (!(voice !== null && voice >= HIM)) return;   // not shown, never cuts
      delete u.probe;
      this.deps.log(`[rem] utterance ${u.n}: his voice over hers (${voice.toFixed(2)}) — counts without the echo gate`);
      this.out('rem:speech_started', { utt: u.n });
    }
    if (u.over !== undefined && !u.cut && text) {
      // Quiet already: just his turn. Otherwise the words decide (06.12.: "mhm" stopped her dead).
      if (this.herVoice() === null) { delete u.over; this.release(u); }
      else if (voice !== null && voice < NOT_HIM) this.release(u);
      else {
        const kind = overlapKind(text);
        if (kind === 'stop') this.cutHer(u, text, 'stop');
        else if (kind === 'talk' && twoWords && (voice === null || voice >= HIM)) this.cutHer(u, text, 'talk');
        else if (kind === 'ack' || kind === 'laugh') {
          this.release(u);
          if (kind === 'laugh' && !u.laughed) { u.laughed = true; this.deps.react?.('laugh'); }
        }
      }
    }
    u.partials++;
    r.turns.setText(text);
    const shown = JUNK_RE.test(text) ? '' : text;
    if (shown !== u.lastSent) {
      u.lastSent = shown;
      this.out('rem:partial', { utt: u.n, text: shown, final: false });
    }
  }

  /** Her words coming back: compared with what she said around its start and says now. */
  private isEcho(u: Utt, text: string): boolean {
    if (u.cut || (u.over === undefined && !u.echoRef)) return false;
    return echoOf(text, [u.echoRef, u.over, this.herVoice()].filter(Boolean).join(' '));
  }

  /** Her own voice came back through the microphone: not his utterance. */
  private dropEcho(r: Rec, u: Utt, at: string): void {
    if (r.utt === u) { r.utt = null; r.turns.reset(); }
    this.release(u);
    this.gate.echo();
    this.deps.log(`[rem] echo dropped utterance ${u.n} (${at})`);
    if (!u.probe) this.out('rem:partial', { utt: u.n, text: '', final: true });
  }

  private cutHer(u: Utt, text: string, why: 'stop' | 'talk' = 'talk'): void {
    u.cut = true;
    u.ducked = false;   // she stops: nothing to turn back up
    this.gate.skip();
    this.deps.log(`[rem] interrupted by utterance ${u.n} (${why}, ${text.split(/\s+/).length} words)`);
    this.deps.interrupt?.(why);
  }

  /** Her voice back to full: it was nothing for her to stop for. */
  private release(u: Utt): void {
    if (!u.ducked) return;
    u.ducked = false;
    this.deps.duck?.(false);
  }

  /** Middle of the last silence of ≥ 350 ms that speech follows, between two sample positions. */
  private pauseCut(r: Rec, from: number, to: number): number | null {
    const a = Math.ceil(from / FRAME), b = Math.floor(to / FRAME);
    let cut: number | null = null;
    let run = 0;
    for (let f = a; f < b; f++) {
      if (r.probs[f] < SILENCE_PROB) { run++; continue; }
      if (run >= FREEZE_PAUSE_FRAMES) cut = (f - Math.floor(run / 2)) * FRAME;
      run = 0;
    }
    return cut;
  }

  /** Text of a piece: nothing without speech in it, silences cut down before Whisper hears it. */
  private async span(r: Rec, s: Float32Array, from: number, to: number): Promise<string> {
    if (to - from < MIN_SAMPLES || this.speechSecs(r, from, to) < MIN_SPAN_SPEECH_SECS) return '';
    return this.text(this.speechOnly(r, s, from, to));
  }

  /** The audio between two positions with every silence cut down to its edges. */
  private speechOnly(r: Rec, s: Float32Array, from: number, to: number): Float32Array {
    const keep: Array<[number, number]> = [];
    const add = (a: number, b: number) => { if (b > a) { const last = keep.at(-1); if (last && last[1] === a) last[1] = b; else keep.push([a, b]); } };
    let f = Math.floor(from / FRAME);
    const fEnd = Math.ceil(to / FRAME);
    const clip = (fr: number) => Math.min(Math.max(fr * FRAME, from), to);
    while (f < fEnd) {
      if (!(r.probs[f] < SILENCE_PROB)) { add(clip(f), clip(f + 1)); f++; continue; }
      let g = f;
      while (g < fEnd && r.probs[g] < SILENCE_PROB) g++;
      if (g - f <= 2 * KEEP_EDGE_FRAMES) add(clip(f), clip(g));
      else { add(clip(f), clip(f + KEEP_EDGE_FRAMES)); add(clip(g - KEEP_EDGE_FRAMES), clip(g)); }
      f = g;
    }
    const n = keep.reduce((k, [a, b]) => k + b - a, 0);
    const out = new Float32Array(n);
    let at = 0;
    for (const [a, b] of keep) { out.set(s.subarray(a, b), at); at += b - a; }
    return out;
  }

  /** Not one frame of possible speech between two positions (a last syllable must not get lost). */
  private silentFrom(r: Rec, from: number, to: number): boolean {
    for (let f = Math.floor(from / FRAME); f < Math.ceil(to / FRAME); f++) if (!(r.probs[f] < SILENCE_PROB)) return false;
    return true;
  }

  private speechSecs(r: Rec, from: number, to: number): number {
    let n = 0;
    for (let f = Math.floor(from / FRAME); f < Math.ceil(to / FRAME) && f < r.probs.length; f++) if (r.probs[f] >= SPEECH_PROB) n++;
    return (n * FRAME) / RATE;
  }

  private async text(samples: Float32Array): Promise<string> {
    try { return this.deps.fix((await this.deps.transcribe(samples)).trim()); } catch (e) {
      this.deps.log(`[rem] transcription failed: ${(e as Error)?.message ?? e}`);
      return '';
    }
  }
}

function join(a: string, b: string): string { return [a, b].filter((x) => x.trim()).join(' ').trim(); }

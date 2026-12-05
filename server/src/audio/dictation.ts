// Streamed dictation sessions.
//
// The app uploads the growing recording in byte-offset chunks WHILE the user
// speaks; this manager decodes what has arrived, cuts pieces of 8-28s at speech
// pauses and transcribes them in the background. After the stop only the last
// few seconds are left, so the result arrives right away regardless of length.
// (Without an incremental decoder — whole-file uploads — the earlier rule
// applies: ~60s pieces, the rest after the stop.)
//
// Sessions live independently of any socket: every call rebinds the sink, so a
// reconnect (`resume`) picks up a dictation that is still uploading or still
// being transcribed, and a finished result is kept for a while to be fetched.

import { nextCut, nextCutLegacy, edgePause, hasSpeech, speechAbove, quietFrom, findPauses, findPauseSplit, encodeWav, MIN_SEGMENT_SECS } from './dictation.segment';
import type { PcmStream } from './adts-pcm';
import type { DictationStat } from './dictation.stats';
import type { CapturedPiece, DictationCapture } from './dictation.capture';

export type DictationFormat = 'adts' | 'file';
export type DictationStatus = 'receiving' | 'processing' | 'done' | 'error';

export interface DictationDeps {
  /** Decode the bytes received so far to 16 kHz mono float32. */
  decode(bytes: Buffer, format: DictationFormat): Promise<Float32Array>;
  transcribeWav(wavBase64: string): Promise<string>;
  /** Corrects known mishearings in a transcribed piece (the dictionary). */
  fix?: (text: string) => string;
  /** Incremental decoder for a streamed ('adts') recording. Without it the whole upload is decoded on each pass. */
  openPcm?: () => PcmStream;
  /** Called once for every dictation that produced a result. */
  onDone?: (stat: DictationStat) => void;
  /** Diagnostics: the finished dictation's audio and pieces, to replay recognition errors offline. */
  onCapture?: (cap: DictationCapture) => void;
  now(): number;
  log(msg: string): void;
}

export type DictationEvent =
  | { type: 'dictation:ack'; id: string; bytes: number }
  | { type: 'dictation:state'; id: string; status: DictationStatus | 'unknown'; bytes: number; text?: string; message?: string }
  | { type: 'dictation:progress'; id: string }
  /** Live text while recording (only after setLive): everything said so far, may still change. */
  | { type: 'dictation:partial'; id: string; text: string }
  | { type: 'dictation:result'; id: string; text: string }
  | { type: 'dictation:error'; id: string; message: string };

export type Sink = (ev: DictationEvent) => void;

export interface DictationOptions {
  decodeThrottleMs?: number;
  heartbeatMs?: number;
  doneTtlMs?: number;
  idleTtlMs?: number;
  /** Where streamed recordings are cut (default: the pause rule). The A/B script injects the earlier rule. */
  cut?: typeof nextCut;
}

const RATE = 16000;
// Same as nextCut's threshold (1.2 x 60s): below this nothing can be cut.
const SEGMENT_READY_SECS = 72;
// Smaller than a couple of AAC frames: decoding may legitimately fail.
const TINY_RECORDING_BYTES = 4096;
// A piece transcribed ahead takes this much of the trailing quiet along, so the last word is not clipped.
const AHEAD_PAD_SECS = 0.15;
// Live text (setLive): at most this often, and only with this much new audio.
const LIVE_EVERY_MS = 1200;
const LIVE_MIN_NEW_SECS = 0.4;
// The open end longer than this is frozen at its last pause, so every live pass stays short (and cheap).
const LIVE_FREEZE_SECS = 4;
// Without any pause, frozen by force before this.
const LIVE_MAX_TAIL_SECS = 12;

/** Live text of one recording: frozen pieces since `from` (≥ the real cursor) and when it last ran. */
interface LiveState { from: number; cursorSeen: number; frozen: string[]; at: number; upTo: number; text: string }

interface Session {
  id: string;
  format: DictationFormat;
  sink: Sink;
  parts: Buffer[];
  pcm: PcmStream | null;      // streamed recordings: decoded incrementally, `parts` stays empty
  received: number;
  status: DictationStatus;
  endTotal: number | null;
  cursor: number;             // samples already handed to Whisper
  texts: string[];
  pieces: CapturedPiece[];    // what went to Whisper as one piece, for the capture
  work: Promise<void>;        // serialized decode/transcribe passes
  passQueued: boolean;
  lastPassAt: number;
  throttleTimer: NodeJS.Timeout | null;
  heartbeat: NodeJS.Timeout | null;
  cancelled: boolean;
  lastActivity: number;
  startedAt: number;
  endedAt: number;
  finishedAt: number;
  text: string;
  error: string;
  computeMs: number;
  audioSecs: number;
  bytesPerSec: number;        // measured on the last decode; 0 = unknown
  restSecs: number;           // audio left to transcribe when the stop arrived
  restMeasured: boolean;
  /**
   * A piece transcribed ahead at a trailing pause: samples [from, to), their
   * text, and how new speech after it is recognised: audio from `checkFrom`
   * (past the fading end of the last word) at or above `above` — a level fixed
   * from the noise in that pause when it was found.
   */
  spec: { from: number; to: number; raw: string; text: string; above: number; checkFrom: number } | null;
  /** A trailing pause after which the speaker went on: not worth transcribing ahead again. */
  specRejected: { from: number; to: number } | null;
  specHit: boolean;           // no transcription had to be started after the stop
  doneAtStop: number;         // sample up to which a finished text existed when the stop arrived
}

export class DictationManager {
  private sessions = new Map<string, Session>();
  private readonly throttleMs: number;
  private readonly heartbeatMs: number;
  private readonly doneTtlMs: number;
  private readonly idleTtlMs: number;
  private readonly cut: typeof nextCut;
  /** Recordings that show their words while being spoken (the app's input bar). */
  private live = new WeakMap<object, LiveState>();

  constructor(private deps: DictationDeps, opts: DictationOptions = {}) {
    this.throttleMs = opts.decodeThrottleMs ?? 500;
    this.heartbeatMs = opts.heartbeatMs ?? 5000;
    this.doneTtlMs = opts.doneTtlMs ?? 15 * 60_000;
    this.idleTtlMs = opts.idleTtlMs ?? 10 * 60_000;
    this.cut = opts.cut ?? nextCut;
  }

  /** This recording shows its words while being spoken: `dictation:partial` during the upload. */
  setLive(id: string): void {
    const s = this.sessions.get(id);
    if (s && !this.live.has(s)) this.live.set(s, { from: 0, cursorSeen: 0, frozen: [], at: -Infinity, upTo: 0, text: '' });
  }

  start(id: string, format: DictationFormat, sink: Sink): void {
    let s = this.sessions.get(id);
    if (!s) {
      const now = this.deps.now();
      s = {
        id, format, sink, parts: [], pcm: format === 'adts' && this.deps.openPcm ? this.deps.openPcm() : null,
        received: 0, status: 'receiving', endTotal: null,
        cursor: 0, texts: [], pieces: [], work: Promise.resolve(), passQueued: false, lastPassAt: 0,
        throttleTimer: null, heartbeat: null, cancelled: false, lastActivity: now, startedAt: now,
        endedAt: 0, finishedAt: 0, text: '', error: '', computeMs: 0, audioSecs: 0, bytesPerSec: 0, restSecs: 0, restMeasured: false, spec: null, specRejected: null, specHit: false, doneAtStop: 0,
      };
      this.sessions.set(id, s);
      this.deps.log(`[dictation] ${id}: start (${format})`);
    }
    s.sink = sink;
    sink({ type: 'dictation:ack', id, bytes: s.received });
  }

  chunk(id: string, offset: number, data: Buffer, sink: Sink): void {
    const s = this.sessions.get(id);
    if (!s) { sink({ type: 'dictation:state', id, status: 'unknown', bytes: 0 }); return; }
    s.sink = sink;
    s.lastActivity = this.deps.now();
    if (s.status === 'receiving' && offset <= s.received && offset + data.length > s.received) {
      const tail = data.subarray(s.received - offset);
      if (s.pcm) s.pcm.push(tail); else s.parts.push(tail);
      s.received += tail.length;
    }
    sink({ type: 'dictation:ack', id, bytes: s.received });
    if (s.status !== 'receiving') return;
    // A gap on a live socket means a chunk was dropped on the way (e.g. by the
    // rate limiter). The client only re-positions on `state` — tell it.
    if (offset > s.received) { this.sendState(s); return; }
    if (s.endTotal !== null) this.maybeFinalize(s);
    else if (s.format === 'adts') this.schedulePass(s);
  }

  end(id: string, totalBytes: number, sink: Sink): void {
    const s = this.sessions.get(id);
    if (!s) { sink({ type: 'dictation:state', id, status: 'unknown', bytes: 0 }); return; }
    s.sink = sink;
    s.lastActivity = this.deps.now();
    if (s.status !== 'receiving') { this.sendState(s); return; }
    s.endTotal = totalBytes;
    s.endedAt = this.deps.now();
    // A piece still being transcribed right now is part of what the user waits for.
    s.doneAtStop = s.spec && s.spec.from === s.cursor ? s.spec.to : s.cursor;
    if (s.received < totalBytes) this.sendState(s); // client resends from here
    this.maybeFinalize(s);
  }

  cancel(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.cancelled = true;
    s.pcm?.release();
    this.clearTimers(s);
    this.sessions.delete(id);
    this.deps.log(`[dictation] ${id}: cancelled`);
  }

  resume(id: string, sink: Sink): void {
    const s = this.sessions.get(id);
    if (!s) { sink({ type: 'dictation:state', id, status: 'unknown', bytes: 0 }); return; }
    s.sink = sink;
    s.lastActivity = this.deps.now();
    this.sendState(s);
  }

  sweep(): void {
    const now = this.deps.now();
    for (const [id, s] of this.sessions) {
      const finished = s.status === 'done' || s.status === 'error';
      if (finished && now - s.finishedAt > this.doneTtlMs) this.sessions.delete(id);
      else if (s.status === 'receiving' && now - s.lastActivity > this.idleTtlMs) {
        this.deps.log(`[dictation] ${id}: abandoned after ${Math.round((now - s.lastActivity) / 1000)}s idle (${s.received} bytes)`);
        this.cancel(id);
      }
    }
  }

  /** Audio bytes still held in memory for a session (tests / diagnostics). */
  bufferedBytes(id: string): number {
    const s = this.sessions.get(id);
    return s ? s.parts.reduce((n, p) => n + p.length, 0) + (s.pcm?.bytes ?? 0) : 0;
  }

  /** Resolves once all queued work for the session has run (tests, E2E). */
  async idle(id: string): Promise<void> {
    for (;;) {
      const s = this.sessions.get(id);
      if (!s) return;
      const w = s.work;
      await w;
      await new Promise((r) => setImmediate(r));
      if (s.work === w && !s.throttleTimer) return;
    }
  }

  // ── internals ──────────────────────────────────────────────────────────

  private sendState(s: Session): void {
    const ev: DictationEvent = { type: 'dictation:state', id: s.id, status: s.status, bytes: s.received };
    if (s.status === 'done') ev.text = s.text;
    if (s.status === 'error') ev.message = s.error;
    s.sink(ev);
  }

  private emit(s: Session, ev: DictationEvent): void {
    if (!s.cancelled) s.sink(ev);
  }

  private clearTimers(s: Session): void {
    if (s.throttleTimer) { clearTimeout(s.throttleTimer); s.throttleTimer = null; }
    if (s.heartbeat) { clearInterval(s.heartbeat); s.heartbeat = null; }
  }

  private schedulePass(s: Session): void {
    if (s.passQueued || s.throttleTimer) return;
    const wait = s.lastPassAt + this.throttleMs - this.deps.now();
    if (wait > 0 && this.throttleMs > 0) {
      s.throttleTimer = setTimeout(() => { s.throttleTimer = null; this.schedulePass(s); }, wait);
      return;
    }
    s.passQueued = true;
    s.work = s.work.then(async () => {
      s.passQueued = false;
      s.lastPassAt = this.deps.now();
      if (s.cancelled || s.status !== 'receiving') return;
      // Without an incremental decoder every pass decodes the whole upload:
      // skip it while no segment can be cut yet (buffered audio estimated from
      // the byte rate measured on the last decode).
      if (!s.pcm && s.bytesPerSec > 0 && s.received / s.bytesPerSec - s.cursor / RATE <= SEGMENT_READY_SECS) return;
      try {
        const samples = await this.transcribeReady(s, false);
        if (samples && s.pcm && !s.cancelled && s.status === 'receiving') await this.transcribeAhead(s, samples);
        if (samples && s.pcm && !s.cancelled && s.status === 'receiving') await this.livePass(s, samples);
      } catch (err) {
        // A mid-stream hiccup is retried by the next pass / the final pass.
        this.deps.log(`[dictation] ${s.id}: stream pass failed (will retry): ${(err as Error).message}`);
      }
    });
  }

  /** Transcribes every piece that can be cut now; returns the decoded samples (null if there is nothing). */
  private async transcribeReady(s: Session, final: boolean): Promise<Float32Array | null> {
    if (s.received === 0) return null; // nothing recorded
    let samples: Float32Array;
    try {
      samples = s.pcm ? await s.pcm.samples() : await this.deps.decode(Buffer.concat(s.parts), s.format);
    } catch (err) {
      // A tap too short to hold one audio frame is "nothing said", not an error.
      if (final && s.received < TINY_RECORDING_BYTES) return null;
      throw err;
    }
    s.audioSecs = samples.length / RATE;
    if (s.audioSecs > 0) s.bytesPerSec = s.received / s.audioSecs;
    if (final && !s.restMeasured) { s.restMeasured = true; s.restSecs = Math.max(0, samples.length - s.doneAtStop) / RATE; }
    if (s.spec) this.settleAhead(s, samples, final);
    // Still quiet after a piece that already has its text: nothing new to cut.
    // (Cutting on would split that piece at a breath pause or transcribe silence.)
    if (s.spec && !final) return samples;
    // Pause rule for streamed recordings; whole-file uploads keep the 60s pieces.
    const cutAt = s.pcm ? this.cut : nextCutLegacy;
    for (;;) {
      if (s.cancelled) return samples;
      const cut = cutAt(samples, s.cursor, RATE, final);
      if (cut === null) return samples;
      const seg = samples.subarray(s.cursor, cut);
      const t0 = Date.now();
      const text = await this.deps.transcribeWav(encodeWav(seg, RATE).toString('base64'));
      const ms = Date.now() - t0;
      s.computeMs += ms;
      this.deps.log(`[dictation] ${s.id}: segment ${s.texts.length + 1} ${(seg.length / RATE).toFixed(1)}s audio -> ${ms}ms${final ? ' (after stop)' : ''}`);
      const fixed = this.fixed(text);
      s.texts.push(fixed);
      s.pieces.push({ from: s.cursor, to: cut, raw: text.trim(), text: fixed });
      s.cursor = cut;
    }
  }

  /**
   * The recording ends in a pause: transcribe what was said since the last cut
   * now. If the stop comes next, the text is already there.
   */
  private async transcribeAhead(s: Session, samples: Float32Array): Promise<void> {
    const from = s.cursor;
    if (s.spec && s.spec.from === from) return;       // settleAhead kept it: still valid, still quiet
    const to = edgePause(samples, from, RATE);
    if (to === null) return;
    // Something was said after this very pause before: what looks like a pause
    // against the speaker's level may be much quieter speech. Never judge it anew.
    if (s.specRejected && s.specRejected.from === from && Math.abs(s.specRejected.to - to) <= RATE * 0.2) return;
    // "Quiet" was judged against the speaker's level. Against the noise in the
    // pause itself the stretch must be quiet too, once the last word has faded.
    const above = speechAbove(samples, to, samples.length, RATE);
    const checkFrom = quietFrom(samples, to, samples.length, RATE, above);
    if (checkFrom === null || hasSpeech(samples, checkFrom, samples.length, RATE, above)) return;
    const seg = samples.subarray(from, Math.min(samples.length, to + Math.floor(RATE * AHEAD_PAD_SECS)));
    const t0 = Date.now();
    let text: string;
    try {
      text = await this.deps.transcribeWav(encodeWav(seg, RATE).toString('base64'));
    } catch (err) {
      // Not needed yet: the normal pass after the stop transcribes it (with its retry).
      this.deps.log(`[dictation] ${s.id}: ahead failed (ignored): ${(err as Error).message}`);
      return;
    }
    const ms = Date.now() - t0;
    s.computeMs += ms;
    if (s.cancelled) return;
    s.spec = { from, to, raw: text.trim(), text: this.fixed(text), above, checkFrom };
    this.deps.log(`[dictation] ${s.id}: ahead ${((to - from) / RATE).toFixed(1)}s audio -> ${ms}ms`);
  }

  /**
   * Live text: the real pieces so far, pieces frozen at pauses since, and the open end.
   * Each pass transcribes only the short open end (plus a piece when it freezes one).
   */
  private async livePass(s: Session, samples: Float32Array): Promise<void> {
    const st = this.live.get(s);
    if (!st) return;
    const now = this.deps.now();
    const end = samples.length;
    if (now - st.at < LIVE_EVERY_MS || end - st.upTo < RATE * LIVE_MIN_NEW_SECS) return;
    // A real piece was cut: its text replaces what was frozen for display.
    if (s.cursor !== st.cursorSeen) { st.cursorSeen = s.cursor; st.from = s.cursor; st.frozen = []; }
    if (st.from < s.cursor) st.from = s.cursor;
    // Speech judged against the noise of the whole recording: pure room noise is never sent
    // to Whisper (it hallucinates "Untertitel im Auftrag des ZDF" on silence).
    const above = speechAbove(samples, 0, end, RATE);
    if (!hasSpeech(samples, st.from, end, RATE, above)) return;
    st.at = now; st.upTo = end;
    const tr = async (a: number, b: number) => this.fixed(await this.deps.transcribeWav(encodeWav(samples.subarray(a, b), RATE).toString('base64')));
    try {
      if (end - st.from > RATE * LIVE_FREEZE_SECS) {
        const pauses = findPauses(samples, st.from + RATE, end - Math.floor(RATE * 0.3), RATE, 0.4);
        let cut: number | null = pauses.length ? Math.floor((pauses[pauses.length - 1].start + pauses[pauses.length - 1].end) / 2) : null;
        if (cut === null && end - st.from > RATE * LIVE_MAX_TAIL_SECS) cut = findPauseSplit(samples, end - 2 * RATE, RATE, 1.5);
        if (cut !== null && cut > st.from) {
          const t = await tr(st.from, cut);
          if (s.cancelled) return;
          if (t) st.frozen.push(t);
          st.from = cut;
        }
      }
      const tail = hasSpeech(samples, st.from, end, RATE, above) ? await tr(st.from, end) : '';
      if (s.cancelled || s.status !== 'receiving') return;
      const text = [...s.texts, ...st.frozen, tail].filter(Boolean).join(' ');
      if (text && text !== st.text) { st.text = text; this.emit(s, { type: 'dictation:partial', id: s.id, text }); }
    } catch (err) {
      // Only the live view: the real pieces and the result are unaffected.
      this.deps.log(`[dictation] ${s.id}: live pass failed (ignored): ${(err as Error).message}`);
    }
  }

  private fixed(text: string): string {
    const t = text.trim();
    if (!t || !this.deps.fix) return t;
    // The dictionary is a convenience: if it fails, the words as heard are the result.
    try { return this.deps.fix(t); } catch (err) { this.deps.log(`[dictation] dictionary fix failed (ignored): ${(err as Error).message}`); return t; }
  }

  /** Decide what the piece transcribed ahead is worth now that more audio (or the stop) has arrived. */
  private settleAhead(s: Session, samples: Float32Array, final: boolean): void {
    const spec = s.spec!;
    if (spec.from !== s.cursor) { s.spec = null; return; }
    if (!hasSpeech(samples, spec.checkFrom, samples.length, RATE, spec.above)) {
      if (!final) return;                               // still quiet: keep waiting
      s.texts.push(spec.text);
      s.pieces.push({ from: spec.from, to: samples.length, raw: spec.raw, text: spec.text });
      s.cursor = samples.length;
      s.specHit = true;
      s.spec = null;
      return;
    }
    // The speaker went on. A piece long enough to stand alone is kept and the
    // cut placed in the pause after it; a short one is transcribed again
    // together with what follows (more context, and no text twice).
    if (spec.to - spec.from >= MIN_SEGMENT_SECS * RATE) {
      const pause = findPauses(samples, spec.from, samples.length, RATE).find((p) => p.end > spec.to && p.start <= spec.to + RATE * 0.2);
      s.texts.push(spec.text);
      s.cursor = pause ? Math.floor((Math.max(pause.start, spec.to) + pause.end) / 2) : spec.to;
      s.pieces.push({ from: spec.from, to: s.cursor, raw: spec.raw, text: spec.text });
    } else {
      s.specRejected = { from: spec.from, to: spec.to };
    }
    s.spec = null;
  }

  private maybeFinalize(s: Session): void {
    if (s.status !== 'receiving' || s.endTotal === null || s.received < s.endTotal) return;
    s.status = 'processing';
    if (s.throttleTimer) { clearTimeout(s.throttleTimer); s.throttleTimer = null; }
    s.heartbeat = setInterval(() => this.emit(s, { type: 'dictation:progress', id: s.id }), this.heartbeatMs);
    s.heartbeat.unref?.();
    s.work = s.work.then(async () => {
      try {
        let samples: Float32Array | null;
        try {
          samples = await this.transcribeReady(s, true);
        } catch (err) {
          // The Whisper sidecar restarts itself after a crash/stall — one
          // retry of the remaining segments usually goes through.
          this.deps.log(`[dictation] ${s.id}: final pass failed, retrying once: ${(err as Error).message}`);
          samples = await this.transcribeReady(s, true);
        }
        const text = s.texts.filter(Boolean).join(' ');
        s.text = text;
        s.status = 'done';
        this.deps.log(`[dictation] ${s.id}: done — ${s.audioSecs.toFixed(1)}s audio, ${this.deps.now() - s.endedAt}ms stop->result, rest ${s.restSecs.toFixed(1)}s${s.specHit ? ' (ready ahead)' : ''}, compute ${s.computeMs}ms, ${text.length} chars`);
        this.emit(s, { type: 'dictation:result', id: s.id, text });
        if (!s.cancelled && s.audioSecs > 0) this.deps.onDone?.({ at: s.endedAt, audioSecs: s.audioSecs, waitMs: this.deps.now() - s.endedAt, restSecs: s.restSecs, specHit: s.specHit });
        if (!s.cancelled && samples && samples.length > 0 && this.deps.onCapture) {
          // After the result went out: costs the user no waiting time, and a failure here is only lost diagnostics.
          try { this.deps.onCapture({ id: s.id, at: s.endedAt, samples, pieces: s.pieces, text }); }
          catch (err) { this.deps.log(`[dictation] ${s.id}: capture failed (ignored): ${(err as Error).message}`); }
        }
      } catch (err) {
        s.error = (err as Error).message || 'Transkription fehlgeschlagen';
        s.status = 'error';
        this.deps.log(`[dictation] ${s.id}: FAILED after ${this.deps.now() - s.endedAt}ms: ${s.error}`);
        this.emit(s, { type: 'dictation:error', id: s.id, message: s.error });
      } finally {
        s.finishedAt = this.deps.now();
        s.parts = []; // keep only the result for `resume`, not the audio
        s.pcm?.release();
        this.clearTimers(s);
      }
    });
  }
}

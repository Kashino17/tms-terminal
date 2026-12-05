/**
 * Rem Live on the phone. Rem's brain runs on the Mac (server/src/rem); the
 * phone is her ears, her voice and her room:
 *
 *   ears   the room's microphone is a dictation with id "rem-…" — the server
 *          hands its result to Rem. The phone ends it at a speech pause (VAD
 *          on the recorder's level) and keeps it off while Rem talks.
 *   voice  rem:speech pieces are played in order; the room's mouth starts
 *          with each piece and follows its envelope; rem:played paces the
 *          server's voice (look-ahead).
 *   room   the page's room (rem-live.js, window.RemRoom) via remCall, its
 *          taps come back as rem:* page messages.
 *   peers  terminals of the other devices (only the app sees them) go to Rem
 *          every 2 s; what Rem does to them comes back as rem:peer_action.
 */
import { useCallback, useEffect, useRef } from 'react';
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { WebSocketService } from '../../services/websocket.service';
import { DictationUpload, type DictationIO } from '../hooks/dictationClient';
import { createSpeechQueue, type SpeechPiece, type SpeechQueue } from '../speech/queue.core.mjs';
import { createVad, micWanted } from './vad.core.mjs';
import { micPlan } from './micPlan.core.mjs';
import { planClips, clipFileName } from './clipCache.core.mjs';
/** Her loudness while someone talks over her, and how long that may last without word from the Mac. */
const DUCK_VOLUME = 0.25;
const DUCK_SAFETY_MS = 3000;
/** A laugh-along waits at most this long for her answer to end. */
const CLIP_AFTER_MS = 6000;
import { createPeerBook } from './peers.core.mjs';
import { REM_AVATAR } from './remAvatar';

const PEERS_EVERY_MS = 2000;
const PUMP_EVERY_MS = 400;
/** Waiting for speech: the recording restarts so its leading silence stays short. */
const IDLE_RESTART_MS = 20_000;
/** A single utterance never runs longer than this. */
const MAX_UTTERANCE_MS = 45_000;
/** Hands-free with the Mac's ears: no speech for this long → a fresh recording (cancelled, nothing sent to Rem). */
const FREE_ROTATE_MS = 30_000;
const KEEP_AWAKE_TAG = 'tms-rem-live';
/**
 * Android's voice-call microphone with echo cancelling (RemMicModule): with it the
 * room keeps listening while Rem speaks, so he can talk over her. Whether her echo
 * is really gone is measured on the Mac (echo gate) before an interruption counts.
 */
const RemMic = Platform.OS === 'android' ? (NativeModules.RemMic as {
  start(): Promise<{ uri: string; aec: boolean }>; stop(): Promise<void>; echoCancel?: boolean;
  // Her voice on the call path (older APKs lack these: then expo-av as before).
  callMode?(on: boolean): Promise<boolean>; voiceLoad?(uri: string): Promise<number>; voicePlay?(id: number): void; voiceRelease?(id: number): void;
  voiceVolume?(v: number): void;
} | undefined) : undefined;
const remMicEvents = RemMic ? new NativeEventEmitter(NativeModules.RemMic) : null;
const HAS_AEC = !!RemMic && RemMic.echoCancel === true;
/** Echo cancelling can be "available" and still fail to come on: then the mic is off while she speaks (review #2). */
let aecWorks = HAS_AEC;
/** The echo-cancelling recorder failed on this phone (start error, no bytes): the expo-av recorder from then on. */
let remMicBroken = false;
const PIECE_PREFIX = 'tms-rem-';

const RECORDING = {
  // Same stream as the dock dictation (useDictation.ts): ADTS is decodable while it grows.
  android: { extension: '.aac', outputFormat: 6, audioEncoder: 3, sampleRate: 16000, numberOfChannels: 1, bitRate: 96000 },
  ios: { extension: '.aac', outputFormat: 'aac ', audioQuality: 96, sampleRate: 16000, numberOfChannels: 1, bitRate: 48000, linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
  web: {},
  isMeteringEnabled: true,
} as const;

type ServerState = 'listen' | 'think' | 'speak' | 'wait' | 'sleep';

interface RemSpeechMsg { turn: number; seq: number; text: string; lang: string; audio: string; ms: number; envelope: number[]; last: boolean }

export interface UseRemLiveArgs {
  call: (fn: string, ...args: unknown[]) => void;
  /** The device Rem lives on (the Mac: it dictates and speaks) and its connection. */
  remDev: string | null;
  remConn: WebSocketService | null;
  /** All other online devices (id + display name) and their sessions. */
  peers: () => Array<{ id: string; name: string; sessionIds: string[] }>;
  connOf: (deviceId: string) => WebSocketService | null;
  /** Rem's Mac has the ears ("rem-listen"): it hears the stream and decides where an utterance ends. */
  listens?: () => boolean;
}

export function useRemLive({ call, remDev, remConn, peers, connOf, listens }: UseRemLiveArgs) {
  const remCall = useCallback((method: string, ...args: unknown[]) => call('remCall', method, args), [call]);

  const s = useRef({
    open: false,
    /** The room shows only its bubble: Rem still talks, but does not listen. */
    minimized: false,
    muted: false,
    avatarSent: false,
    server: 'listen' as ServerState,
    playing: false,
    turn: -1,
    queue: null as SpeechQueue | null,
    pieces: new Map<number, RemSpeechMsg>(),
    /** Her reaction clips, prepared natively (id from the Mac → native player id). */
    clips: new Map<string, { nid: number; uri: string }>(),
    /** A clip to play once her current answer is over (she laughs along, then goes on). */
    clipAfter: null as { id: string; until: number } | null,
    clipMissLogged: false,
    /** Talked over: her voice is quieter until the Mac says otherwise (or this safety runs out). */
    duckTimer: null as ReturnType<typeof setTimeout> | null,
    // microphone
    rec: null as { stop(): Promise<void> } | null,
    /** The last mic plan (logged on change). */
    lastPlan: 'off' as string,
    uri: null as string | null,
    upload: null as DictationUpload | null,
    /** The finished utterance, waiting for its transcript. */
    pending: null as DictationUpload | null,
    pendingUri: null as string | null,
    lastLevel: 0,
    lastLevelAt: 0,
    recStartedAt: 0,
    speechAt: 0,
    /** Loudest reading of this recording (diagnostics). */
    peakDb: -160,
    pump: null as ReturnType<typeof setInterval> | null,
    vad: createVad(),
    micBusy: false,
    /** The room was opened before the Mac's connection was known: it opens itself once it is. */
    awaitConn: false,
    awaitTimer: null as ReturnType<typeof setTimeout> | null,
    /** Call mode wanted (room open) / really on (false with headphones): her voice then plays as a call. */
    callWanted: false,
    micAgain: false,
    callOn: false,
    /** The orb or the circle is held: talk until released. */
    holding: false,
    /** How the running recording listens: the Mac's ears (free/ptt) or the phone's own VAD (legacy server). */
    recMode: null as 'free' | 'ptt' | 'legacy' | null,
    /** The finished upload came from the phone's VAD: its result is the text (newer: the Mac says it as rem:partial). */
    pendingLegacy: false,
    /** Hands-free: the Mac heard speech start (or a recording began) — drives the rotation. */
    lastSpeechAt: 0,
    uttOpen: false,
    /** Rem was opened by holding the circle (room closed): she hears only while held, answers in the bubble. */
    bg: false,
  }).current;
  /** The room is not on screen: words go to the speech bubble at the circle. */
  const outside = () => !s.open || s.minimized;
  const book = useRef(createPeerBook()).current;
  const connRef = useRef(remConn);
  connRef.current = remConn;
  const argsRef = useRef({ peers, connOf });
  argsRef.current = { peers, connOf };
  const listensRef = useRef(listens);
  listensRef.current = listens;

  const send = useCallback((type: string, payload: Record<string, unknown> = {}) => connRef.current?.send({ type, payload } as never) ?? false, []);

  /** One line into the Mac's server log — the only window onto what the phone's recorder did. */
  const phoneLog = useCallback((text: string) => { send('rem:log', { text }); }, [send]);

  // ── microphone ───────────────────────────────────────────────────────────
  const stopRecording = useCallback(async (keepUpload: boolean) => {
    const rec = s.rec; const uri = s.uri; const upload = s.upload;
    s.rec = null; s.uri = null;
    if (s.pump) { clearInterval(s.pump); s.pump = null; }
    s.vad.reset();
    if (rec) await rec.stop().catch(() => {});
    if (keepUpload && upload) {
      // The utterance: send the rest and end it — the server transcribes and hands the text to Rem.
      // The file stays until the result arrives (a reconnect may need it again).
      s.pending = upload; s.pendingUri = uri; s.upload = null;
      s.pendingLegacy = s.recMode === 'legacy';
      s.recMode = null;
      await upload.finish().catch(() => {});
    } else {
      if (upload && !upload.done) send('dictation:cancel', { id: upload.id });
      s.upload = null;
      s.recMode = null;
      if (uri) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  }, [s, send]);

  /** What the microphone should do now: off, the Mac's ears (free/ptt), or the phone's own VAD for an older Mac. */
  const plan = useCallback((): 'off' | 'free' | 'ptt' | 'legacy' => {
    const base = { open: s.open, minimized: s.minimized, muted: s.muted, playing: s.playing, server: s.server, connected: !!connRef.current };
    if (!listensRef.current?.()) return micWanted(base) ? 'legacy' : 'off';
    return micPlan({ ...base, holding: s.holding, aec: aecWorks });
  }, [s]);

  const onLevel = useCallback((db: number) => {
    const now = Date.now();
    const lvl = Math.max(0, Math.min(1, (db + 60) / 45));
    // The orb's bars: only real changes, at most ~7 per second (every call crosses the bridge).
    if (Math.abs(lvl - s.lastLevel) > 0.04 && now - s.lastLevelAt > 140) { s.lastLevel = lvl; s.lastLevelAt = now; remCall('level', lvl); }
    if (db > s.peakDb) s.peakDb = db;
    if (s.recMode === 'free') {
      // The Mac decides what an utterance is. Here only: a long silence → a fresh recording.
      if (!s.uttOpen && s.lastSpeechAt && now - s.lastSpeechAt > FREE_ROTATE_MS) {
        s.lastSpeechAt = now;
        void stopRecording(false).then(() => { void syncMic(); });
      }
      return;
    }
    if (s.recMode !== 'legacy') return;
    const ev = s.vad.feed(db, now);
    // Why a recording ended + what the room sounded like: the Mac's log is the only place the Fold's real levels show up.
    const report = (why: string, ms: number) => send('rem:vad', { why, ms, peak: Math.round(s.peakDb), ...s.vad.stats() });
    if (ev === 'speech-start' && s.upload && !s.speechAt) {
      s.speechAt = now;
      s.upload.begin();
      s.pump = setInterval(() => { s.upload?.pump().catch(() => {}); }, PUMP_EVERY_MS);
      remCall('you', '…', false);
    } else if (ev === 'speech-end' || (s.speechAt && now - s.speechAt > MAX_UTTERANCE_MS)) {
      if (!s.speechAt) return;
      report(ev === 'speech-end' ? 'pause' : 'cap', now - s.speechAt);
      s.speechAt = 0;
      // Until the server answers, Rem is thinking — the mic must not reopen and talk over it.
      s.server = 'think';
      remCall('setState', 'think');
      void stopRecording(true);
    } else if (!s.speechAt && s.recStartedAt && now - s.recStartedAt > IDLE_RESTART_MS) {
      // (recStartedAt is 0 until createAsync returns — its status callback fires earlier: no idle restart then.)
      // Nothing said for a while: start over, so the next utterance does not carry a long silence.
      report('idle', now - s.recStartedAt);
      s.recStartedAt = now;   // reported once, even before the restart lands
      void stopRecording(false).then(() => { void syncMic(); });
    }
  // syncMic is defined below and stable
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, remCall, send, stopRecording]);

  const startRecording = useCallback(async (mode: 'free' | 'ptt' | 'legacy') => {
    const conn = connRef.current;
    if (!conn) return;
    const { granted } = await Audio.requestPermissionsAsync();
    if (!granted) { remCall('text', -1, 'Ich brauche dein Mikrofon, damit ich dich hören kann.'); return; }
    let rec: { stop(): Promise<void> } | null = null;
    let uri: string | null = null;
    let native = false;
    if (RemMic && remMicEvents && mode !== 'legacy' && !remMicBroken) {
      // The echo-cancelling recorder: same growing ADTS file, levels as events.
      const sub = remMicEvents.addListener('RemMicLevel', (e: { db?: number }) => { if (typeof e?.db === 'number') onLevel(e.db); });
      const started = await RemMic.start().catch((e: Error) => { phoneLog(`RemMic start failed: ${e?.message ?? e} — using the normal recorder`); return null; });
      if (started) {
        if (!started.aec) { aecWorks = false; phoneLog('RemMic: echo cancelling did not come on — mic stays off while Rem speaks'); }
        uri = started.uri;
        native = true;
        rec = { stop: async () => { sub.remove(); await RemMic.stop().catch(() => {}); } };
      } else { sub.remove(); remMicBroken = true; aecWorks = false; }
    }
    if (!rec) {
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true, staysActiveInBackground: true });
      const { recording } = await Audio.Recording.createAsync(RECORDING as never, (st) => {
        if (st.isRecording && typeof st.metering === 'number') onLevel(st.metering);
      }, 100);
      uri = recording.getURI();
      rec = { stop: () => recording.stopAndUnloadAsync().then(() => {}) };
    }
    if (!uri) { await rec.stop().catch(() => {}); phoneLog('recorder gave no file'); return; }
    const file = uri;
    const io: DictationIO = {
      send: (msg) => connRef.current?.send(msg) ?? false,
      fileSize: async () => {
        const info = await FileSystem.getInfoAsync(file);
        return info.exists && typeof (info as { size?: number }).size === 'number' ? (info as { size: number }).size : 0;
      },
      readBase64: (position, length) => FileSystem.readAsStringAsync(file, { encoding: FileSystem.EncodingType.Base64, position, length }),
      now: () => Date.now(),
    };
    s.rec = rec; s.uri = uri; s.recStartedAt = Date.now(); s.speechAt = 0; s.peakDb = -160;
    s.recMode = mode;
    // "rem-" makes the server hand the result to Rem instead of the dock.
    const id = `rem-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    if (mode === 'legacy') { s.upload = new DictationUpload(id, 'adts', false, io); return; }
    // The Mac's ears: the stream starts at once, the Mac finds the speech in it.
    s.upload = new DictationUpload(id, 'adts', false, io, { mode });
    s.upload.begin();
    s.pump = setInterval(() => { s.upload?.pump().catch(() => {}); }, PUMP_EVERY_MS);
    s.lastSpeechAt = Date.now(); s.uttOpen = false;
    if (mode === 'ptt') remCall('you', '…', false);
    if (native) {
      // A recorder that starts but never writes would leave Rem deaf without a word.
      const mine = rec;
      setTimeout(() => {
        if (s.rec !== mine) return;
        void io.fileSize().then((n) => {
          if (n > 0 || s.rec !== mine) return;
          phoneLog('RemMic: no bytes after 3 s — switching to the normal recorder');
          remMicBroken = true; aecWorks = false;
          const keep = s.recMode === 'ptt';
          void stopRecording(keep).then(() => { void syncMic(); });
        });
      }, 3000);
    }
  // syncMic/stopRecording are defined around it and stable
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, remCall, onLevel, phoneLog]);

  /** Mic on exactly while Rem listens (or is held); serialized, so on/off never overlap. */
  const syncMic = useCallback(async () => {
    // Busy: run once more afterwards — a skipped call left call mode on or off wrongly.
    if (s.micBusy) { s.micAgain = true; return; }
    s.micBusy = true;
    try {
      // While the room is open her voice plays on the call path: the phone's echo canceller
      // only subtracts what plays there (05.12.: 0 of 60 echo probes clean with media playback).
      // Minimized, it stays on until she has finished speaking: switching under a playing
      // piece moved her voice to the earpiece (06.12., "stumpf").
      // Minimized it may only stay on, never come on (that too would switch under a playing piece).
      const wantCall = !!RemMic?.callMode && !remMicBroken && s.open && (!s.minimized || (s.playing && s.callWanted)) && !!connRef.current;
      if (wantCall !== s.callWanted) {
        s.callWanted = wantCall;
        s.callOn = await RemMic!.callMode!(wantCall).catch(() => false);
        phoneLog(`call mode ${wantCall ? (s.callOn ? 'on (loudspeaker)' : 'not on (headphones or refused)') : 'off'}`);
      }
      for (let i = 0; i < 4; i++) {
        const want = plan();
        if (want !== s.lastPlan) {
          // Every change of what the mic should do, with why: the Mac's log is the only view of it.
          phoneLog(`mic ${s.lastPlan}→${want} (server ${s.server}, playing ${s.playing}, open ${s.open}, min ${s.minimized}, muted ${s.muted}, aec ${aecWorks}, rec ${s.rec ? s.recMode : 'none'})`);
          s.lastPlan = want;
        }
        if (s.rec && want !== s.recMode) {
          // What was said goes to the Mac: a released hold, or the room moving on (Rem thinks, speaks).
          // Muted, minimized, closed: dropped. The phone's own VAD sends only a started utterance.
          const keep = s.recMode === 'legacy' ? !!s.speechAt : s.recMode === 'ptt' || (s.open && !s.minimized && !s.muted);
          await stopRecording(keep);
        } else if (!s.rec && want !== 'off') {
          await startRecording(want).catch((e: Error) => { phoneLog(`mic start (${want}) failed: ${e?.message ?? e}`); });
          if (!s.rec) break;   // did not start (no permission, no Mac, error): no retry loop
        }
        else break;
      }
    } finally {
      s.micBusy = false;
      if (s.micAgain) { s.micAgain = false; void syncMic(); }
    }
  }, [s, plan, startRecording, stopRecording, phoneLog]);

  // ── Rem's voice ──────────────────────────────────────────────────────────
  const showState = useCallback(() => {
    remCall('setState', s.playing ? 'speak' : s.server);
  }, [s, remCall]);

  /** Her voice quieter (talked over) or back to full. Never left quiet: a safety lifts it after 3 s. */
  const duckVoice = useCallback((on: boolean) => {
    if (s.duckTimer) { clearTimeout(s.duckTimer); s.duckTimer = null; }
    RemMic?.voiceVolume?.(on ? DUCK_VOLUME : 1);
    if (on) s.duckTimer = setTimeout(() => { s.duckTimer = null; RemMic?.voiceVolume?.(1); }, DUCK_SAFETY_MS);
  }, [s]);

  const playClip = useCallback((id: string) => {
    const c = s.clips.get(id);
    if (!c || !RemMic?.voicePlay) {
      if (!s.clipMissLogged) { s.clipMissLogged = true; send('rem:log', { text: `clip ${id} not loaded — skipped` }); }
      return;
    }
    RemMic.voicePlay(c.nid);
  }, [s, send]);

  /** The Mac's clip list (room open): new ones prepared, gone ones freed, known ones kept. */
  const loadClips = useCallback(async (list: Array<{ id: string; audio: string }>) => {
    if (!RemMic?.voiceLoad || !RemMic.voiceRelease) return;
    const plan = planClips([...s.clips.keys()], list);
    for (const id of plan.release) {
      const c = s.clips.get(id); s.clips.delete(id);
      if (c) { RemMic.voiceRelease(c.nid); FileSystem.deleteAsync(c.uri, { idempotent: true }).catch(() => {}); }
    }
    let failed = 0;
    for (const id of plan.load) {
      const clip = list.find((c) => c.id === id);
      if (!clip) continue;
      try {
        const uri = `${FileSystem.cacheDirectory}${clipFileName(id)}`;
        await FileSystem.writeAsStringAsync(uri, clip.audio, { encoding: FileSystem.EncodingType.Base64 });
        s.clips.set(id, { nid: await RemMic.voiceLoad(uri), uri });
      } catch { failed++; }
    }
    s.clipMissLogged = false;
    if (plan.load.length) send('rem:log', { text: `clips: ${plan.load.length - failed} loaded${failed ? `, ${failed} failed` : ''}, ${s.clips.size} ready` });
  }, [s, send]);

  const stopVoice = useCallback(() => {
    duckVoice(false);
    s.clipAfter = null;
    s.queue?.stop(); s.queue = null; s.pieces.clear();
    remCall('stop');
    if (s.playing) { s.playing = false; showState(); void syncMic(); }
  }, [s, remCall, showState, syncMic, duckVoice]);

  const queueFor = useCallback((turn: number): SpeechQueue => {
    if (s.queue && s.turn === turn) return s.queue;
    s.queue?.stop(); s.pieces.clear();
    s.turn = turn;
    const load = async (piece: SpeechPiece) => {
      const uri = `${FileSystem.cacheDirectory}${PIECE_PREFIX}${turn}-${piece.seq}.mp3`;
      await FileSystem.writeAsStringAsync(uri, piece.audio, { encoding: FileSystem.EncodingType.Base64 });
      // Native whenever it exists: it picks call or media path when the piece PLAYS (06.12.: dull voice
      // when call mode ended under a piece prepared as a call).
      if (RemMic?.voiceLoad && remMicEvents) {
        const id = await RemMic.voiceLoad(uri);
        let ended = false;
        let sub: { remove(): void } | null = null;
        return {
          play(onEnd: () => void) {
            const end = () => { if (!ended) { ended = true; sub?.remove(); onEnd(); } };
            sub = remMicEvents.addListener('RemVoiceEnd', (e: { id: number }) => { if (e.id === id) end(); });
            RemMic.voicePlay!(id);
          },
          unload() {
            ended = true;
            sub?.remove();
            RemMic.voiceRelease!(id);
            FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
          },
        };
      }
      const { sound } = await Audio.Sound.createAsync({ uri }, { shouldPlay: false });
      let ended = false;
      return {
        play(onEnd: () => void) {
          const end = () => { if (!ended) { ended = true; onEnd(); } };
          sound.setOnPlaybackStatusUpdate((st) => {
            if (!st.isLoaded) { if ('error' in st && st.error) end(); return; }
            if (st.didJustFinish) end();
          });
          sound.playAsync().catch(end);
        },
        unload() {
          ended = true;
          sound.setOnPlaybackStatusUpdate(null);
          sound.unloadAsync().catch(() => {});
          FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
        },
      };
    };
    const q = createSpeechQueue({
      load,
      onPart: () => {},
      // A piece starts now: the mouth starts with it, and the server may voice further ahead.
      onPlayed: (seq) => {
        const p = s.pieces.get(seq);
        if (p && p.text) {
          if (outside()) remCall('say', { rem: p.text });
          else remCall('speak', { turn, seq, text: p.text, lang: p.lang, envelope: p.envelope, ms: p.ms });
        }
        send('rem:played', { seq });
      },
      onDone: () => {
        if (s.queue !== q) return;
        s.queue = null; s.playing = false; showState(); if (outside()) remCall('say', { done: true }); void syncMic();
        const after = s.clipAfter; s.clipAfter = null;
        if (after && Date.now() < after.until) playClip(after.id);
      },
      onError: () => { if (s.queue === q) { s.queue = null; s.playing = false; showState(); if (outside()) remCall('say', { done: true }); void syncMic(); } },
    });
    s.queue = q;
    return q;
  }, [s, remCall, send, showState, syncMic, playClip]);

  // ── page → here ──────────────────────────────────────────────────────────
  const onPage = useCallback((type: string, payload: Record<string, unknown>): boolean => {
    if (!type.startsWith('rem:')) return false;
    switch (type) {
      case 'rem:needAvatar':
        if (!s.avatarSent) { s.avatarSent = true; remCall('avatar', REM_AVATAR); }
        return true;
      case 'rem:open':
        // Right after the app starts, or while the Mac restarts, its connection is not known yet
        // (the device check runs every 20 s). Giving up here made Rem "never connected" (06.12.):
        // the room waits instead and opens by itself the moment the Mac is there.
        if (!connRef.current) {
          s.awaitConn = true; s.minimized = false;
          // Own negative "turns": the page clears its line only when the turn changes, and a text sets "speak".
          remCall('text', -2, 'Verbinde mit dem Mac …');
          remCall('setState', 'sleep');
          if (s.awaitTimer) clearTimeout(s.awaitTimer);
          s.awaitTimer = setTimeout(() => {
            s.awaitTimer = null;
            if (s.awaitConn) { remCall('text', -3, 'Der Mac antwortet gerade nicht – ich bleib dran.'); remCall('setState', 'sleep'); }
          }, 12_000);
          return true;
        }
        s.awaitConn = false;
        if (s.awaitTimer) { clearTimeout(s.awaitTimer); s.awaitTimer = null; }
        // Mute holds for one visit (the page unmutes too): reopened, she hears him again.
        s.muted = false;
        // Again from the bubble: listening resumes.
        if (s.open) { s.minimized = false; send('rem:open', { greet: false }); void syncMic(); return true; }
        s.open = true; s.minimized = false; s.bg = false;
        activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
        Audio.setAudioModeAsync({ playsInSilentModeIOS: true, staysActiveInBackground: true, shouldDuckAndroid: true }).catch(() => {});
        send('rem:open', { greet: true });
        void syncMic();
        return true;
      case 'rem:close':
        s.awaitConn = false;
        if (s.awaitTimer) { clearTimeout(s.awaitTimer); s.awaitTimer = null; }
        s.open = false; s.minimized = false; s.bg = false; s.holding = false;
        stopVoice();
        void stopRecording(false).then(() => syncMic());   // also ends call mode
        deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
        send('rem:close');
        return true;
      case 'rem:minimize':
        // Teil 1: the room stays alive while the app is open; the page shows the bubble.
        s.minimized = true;
        remCall('minimize');
        void syncMic();   // frees the recorder for the terminal dictation
        return true;
      case 'rem:type':
        stopVoice();
        if (typeof payload.text === 'string') send('rem:type', { text: payload.text });
        return true;
      case 'rem:stop':
        stopVoice();
        send('rem:stop');
        return true;
      case 'rem:forget':
        send('rem:forget');
        return true;
      case 'rem:mic':
        s.muted = payload.muted === true;
        void syncMic();
        return true;
      case 'rem:hold': {
        // Hold to talk (the room's orb, the circle outside): only what is said while held counts.
        const down = payload.down === true;
        if (down === s.holding) return true;
        if (down && !connRef.current) { if (payload.where === 'circle') remCall('say', { note: 'Der Mac ist gerade nicht verbunden.' }); return true; }
        // An older Mac has no ears for it (it would never answer a release): the orb stays a tap.
        if (down && !listensRef.current?.()) { if (payload.where === 'circle') remCall('say', { note: 'Halten geht erst nach dem Mac-Update (tms-terminal update).' }); return true; }
        s.holding = down;
        remCall('holding', down);
        if (down) {
          if (s.playing || s.server === 'speak') { stopVoice(); send('rem:stop'); }
          if (!s.open && !s.bg) {
            // Rem without the room: open her quietly, no greeting; the room's own open replaces it.
            s.bg = true;
            Audio.setAudioModeAsync({ playsInSilentModeIOS: true, staysActiveInBackground: true, shouldDuckAndroid: true }).catch(() => {});
            send('rem:open', { greet: false, background: true });
          }
        } else if (s.upload && s.recMode === 'ptt') {
          send('rem:ptt_end', { id: s.upload.id });
          // A turn follows (or the Mac drops a too-short hold and says so): no free listening meanwhile.
          s.server = 'think'; showState();
        } else if (!s.micBusy) {
          // Released and nothing was recording: no answer will come — never wait for one.
          phoneLog(`hold released without a recording (rec ${s.rec ? s.recMode : 'none'})`);
          if (payload.where === 'circle' || outside()) remCall('say', { note: 'Das Mikrofon ging nicht an – versuch es nochmal.' });
          else remCall('you', '', false);
        }
        void syncMic();
        return true;
      }
      case 'rem:confirm':
        send('rem:confirm', { id: payload.id, ok: payload.ok === true });
        return true;
      case 'rem:openUrl':
        if (typeof payload.url === 'string') Linking.openURL(/^https?:/.test(payload.url) ? payload.url : `https://${payload.url}`).catch(() => {});
        return true;
      default:
        return true;
    }
  }, [s, remCall, send, stopVoice, stopRecording, syncMic, showState, phoneLog]);
  const onPageRef = useRef(onPage);
  onPageRef.current = onPage;

  // ── server → here (every device's messages pass; Rem's only from remDev) ──
  const onServer = useCallback((srvId: string, m: { type?: string; sessionId?: string; payload?: any }): boolean => {
    if (!m || typeof m.type !== 'string') return false;
    if (srvId !== remDev) { book.note(srvId, m); return false; }
    const mine = m.type.startsWith('dictation:') ? [s.upload, s.pending].find((u) => u && m.payload?.id === u.id) : null;
    if (mine) {
      const out = mine.onServer(m as never);
      if (out === 'result' || out === 'error') {
        if (s.pending === mine) {
          s.pending = null;
          if (s.pendingUri) FileSystem.deleteAsync(s.pendingUri, { idempotent: true }).catch(() => {});
          s.pendingUri = null;
        }
        if (s.pendingLegacy || mine === s.upload) {
          const text = out === 'result' ? (mine.text ?? '').trim() : '';
          if (text) remCall('you', text, true);
          else { remCall('you', '', false); s.server = 'listen'; showState(); void syncMic(); }
        }
        // The Mac's ears: the words came as rem:partial; the upload's result only closes it.
      } else if (out === 'restart' && mine.isEnded) mine.finish().catch(() => {});
      return true;
    }
    if (!m.type.startsWith('rem:')) return false;
    const p = m.payload ?? {};
    switch (m.type) {
      case 'rem:speech_started':
        s.uttOpen = true; s.lastSpeechAt = Date.now();
        if (outside()) remCall('say', { you: '…' }); else remCall('you', '…', false);
        break;
      case 'rem:speech_stopped':
        s.uttOpen = false; s.lastSpeechAt = Date.now();
        break;
      case 'rem:partial': {
        // Live text while he speaks; the final one is what Rem answers to.
        const text = typeof p.text === 'string' ? p.text : '';
        const out = outside();
        if (!p.final) { if (out) remCall('say', { you: text || '…' }); else remCall('you', text || '…', false); break; }
        if (text) { if (out) remCall('say', { you: text, youFinal: true }); else remCall('you', text, true); s.server = 'think'; showState(); }
        else {
          // Nothing worth answering (noise, a too-short hold): back to listening.
          if (out) remCall('say', { note: 'Nichts verstanden – halt mich gedrückt, solange du sprichst.' });
          else remCall('you', '', false);
          if (s.server === 'think') { s.server = 'listen'; showState(); }
        }
        void syncMic();
        break;
      }
      case 'rem:state':
        s.server = p.state as ServerState;
        showState();
        void syncMic();
        break;
      case 'rem:speech': {
        const piece = p as RemSpeechMsg;
        if (piece.turn < s.turn) break;
        s.pieces.set(piece.seq, piece);
        if (piece.audio || piece.last) {
          if (piece.audio && !s.playing) { s.playing = true; showState(); void syncMic(); }
          queueFor(piece.turn).push({ seq: piece.seq, index: piece.seq, first: false, last: piece.last, audio: piece.audio });
        }
        break;
      }
      case 'rem:interrupt':
        // He talked over her (the Mac heard his own words): her voice stops, his utterance goes on.
        stopVoice();
        break;
      case 'rem:duck': duckVoice(p.on === true); break;
      case 'rem:clips':
        if (Array.isArray(p.clips)) void loadClips(p.clips as Array<{ id: string; audio: string }>);
        break;
      case 'rem:clip': {
        // A reaction in her voice: now (after a stop, in his pause), or once her answer is over.
        if (typeof p.id !== 'string') break;
        if (p.after === true && s.playing) s.clipAfter = { id: p.id, until: Date.now() + CLIP_AFTER_MS };
        else playClip(p.id);
        break;
      }
      case 'rem:text':
        if (outside()) remCall('say', { rem: p.text, done: true }); else remCall('text', p.turn, p.text);
        break;
      case 'rem:card': remCall('card', p); break;
      case 'rem:panel': remCall('panel', p); break;
      case 'rem:sources': remCall('sources', p.urls); break;
      case 'rem:terminals': remCall('setTerminals', p.terminals); break;
      case 'rem:confirm': remCall('confirm', p); break;
      case 'rem:peer_action': {
        const dev = argsRef.current.peers().find((d) => d.name === p.device);
        const conn = dev ? argsRef.current.connOf(dev.id) : null;
        if (!conn || typeof p.sessionId !== 'string' || typeof p.data !== 'string') break;
        // A key press answers a question — only while that question is still open (Rem's list may be 2 s old).
        if (p.action === 'press' && !book.hasPrompt(p.sessionId)) { remCall('text', -1, 'Die Frage ist dort nicht mehr offen – ich habe nichts gedrückt.'); break; }
        conn.send({ type: 'terminal:input', sessionId: p.sessionId, payload: { data: p.data } } as never);
        // A paste is a message: Enter after the terminal took the text.
        if (p.action === 'paste') setTimeout(() => conn.send({ type: 'terminal:input', sessionId: p.sessionId, payload: { data: '\r' } } as never), 80);
        book.forget(p.sessionId);
        break;
      }
      default: break;
    }
    return true;
  }, [remDev, s, book, remCall, showState, syncMic, queueFor, stopVoice, duckVoice, loadClips, playClip]);

  // ── peers → Rem, while the room is open ──────────────────────────────────
  useEffect(() => {
    const t = setInterval(() => {
      if (!s.open && !s.bg) return;
      for (const d of argsRef.current.peers()) send('rem:peers', { device: d.name, terminals: book.list(d.id, d.name, d.sessionIds) });
    }, PEERS_EVERY_MS);
    return () => clearInterval(t);
  }, [s, send, book]);

  // The Mac's connection came back (it can vanish for a moment when /health hangs): the same
  // socket returns without a "connected" event — put the mic where the plan wants it.
  useEffect(() => {
    if (remConn && s.awaitConn) {
      // Opened while the Mac was not there yet: now it is — open as if just tapped.
      phoneLog('room: Mac connection there now — opening the waiting room');
      remCall('text', -4, '');
      onPageRef.current?.('rem:open', {});
      return;
    }
    if (remConn && (s.open || s.bg)) void syncMic();
  }, [remConn, s, syncMic, remCall, phoneLog]);

  // Reconnect: the server forgot the room — open it again (quietly) and resume an upload.
  useEffect(() => {
    if (!remConn) return;
    return remConn.addStateListener((st) => {
      if (st !== 'connected' || (!s.open && !s.bg)) return;
      send('rem:open', s.open ? { greet: false } : { greet: false, background: true });
      s.pending?.onReconnect();
    });
  }, [remConn, s, send]);

  // The app goes to the background: the circle's quiet session ends — outside TMS the
  // Rem bubble (its own connection) takes over, and two voices must not announce.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'background') return;
      // A finger on the orb never lifts in the background: no hold may outlive it (review #9).
      if (s.holding) { s.holding = false; remCall('holding', false); void syncMic(); }
      if (!s.bg || s.open) return;
      s.bg = false;
      send('rem:close');
    });
    return () => sub.remove();
  }, [s, send, remCall, syncMic]);

  // The echo-cancelling recorder lost its input (route change, audioserver restart): end this
  // recording like a plan change would, then let the plan start a fresh one (review #5).
  useEffect(() => {
    if (!remMicEvents) return;
    const sub = remMicEvents.addListener('RemMicError', () => {
      if (!s.rec) return;
      const keep = s.recMode === 'ptt' || (s.open && !s.minimized && !s.muted);
      void stopRecording(keep).then(() => new Promise((r) => setTimeout(r, 1000))).then(() => { void syncMic(); });
    });
    return () => sub.remove();
  }, [s, stopRecording, syncMic]);

  // Leaving the screen for good.
  useEffect(() => () => {
    s.open = false;
    s.queue?.stop();
    if (s.pump) clearInterval(s.pump);
    s.rec?.stop().catch(() => {});
    if (s.callWanted) { s.callWanted = false; s.callOn = false; RemMic?.callMode?.(false).catch(() => {}); }
    deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
  }, [s]);

  /** A new page (WebView recreated): it has no avatar and no room yet. */
  const pageReset = useCallback(() => {
    s.avatarSent = false;
    s.holding = false;
    if (s.bg && !s.open) { s.bg = false; send('rem:close'); }
    if (!s.open) return;
    s.open = false;
    stopVoice();
    void stopRecording(false).then(() => syncMic());
    deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    send('rem:close');
  }, [s, stopVoice, stopRecording, syncMic, send]);

  return { onPage, onServer, pageReset };
}

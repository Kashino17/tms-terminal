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
import { Linking } from 'react-native';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { WebSocketService } from '../../services/websocket.service';
import { DictationUpload, type DictationIO } from '../hooks/dictationClient';
import { createSpeechQueue, type SpeechPiece, type SpeechQueue } from '../speech/queue.core.mjs';
import { createVad, micWanted } from './vad.core.mjs';
import { createPeerBook } from './peers.core.mjs';
import { REM_AVATAR } from './remAvatar';

const PEERS_EVERY_MS = 2000;
const PUMP_EVERY_MS = 400;
/** Waiting for speech: the recording restarts so its leading silence stays short. */
const IDLE_RESTART_MS = 20_000;
/** A single utterance never runs longer than this. */
const MAX_UTTERANCE_MS = 45_000;
const KEEP_AWAKE_TAG = 'tms-rem-live';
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
}

export function useRemLive({ call, remDev, remConn, peers, connOf }: UseRemLiveArgs) {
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
    // microphone
    rec: null as Audio.Recording | null,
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
  }).current;
  const book = useRef(createPeerBook()).current;
  const connRef = useRef(remConn);
  connRef.current = remConn;
  const argsRef = useRef({ peers, connOf });
  argsRef.current = { peers, connOf };

  const send = useCallback((type: string, payload: Record<string, unknown> = {}) => connRef.current?.send({ type, payload } as never) ?? false, []);

  // ── microphone ───────────────────────────────────────────────────────────
  const stopRecording = useCallback(async (keepUpload: boolean) => {
    const rec = s.rec; const uri = s.uri; const upload = s.upload;
    s.rec = null; s.uri = null;
    if (s.pump) { clearInterval(s.pump); s.pump = null; }
    s.vad.reset();
    if (rec) await rec.stopAndUnloadAsync().catch(() => {});
    if (keepUpload && upload) {
      // The utterance: send the rest and end it — the server transcribes and hands the text to Rem.
      // The file stays until the result arrives (a reconnect may need it again).
      s.pending = upload; s.pendingUri = uri; s.upload = null;
      await upload.finish().catch(() => {});
    } else {
      if (upload && !upload.done) send('dictation:cancel', { id: upload.id });
      s.upload = null;
      if (uri) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  }, [s, send]);

  const wantMic = useCallback(() => micWanted({ open: s.open, minimized: s.minimized, muted: s.muted, playing: s.playing, server: s.server, connected: !!connRef.current }), [s]);

  const onLevel = useCallback((db: number) => {
    const now = Date.now();
    const lvl = Math.max(0, Math.min(1, (db + 60) / 45));
    // The orb's bars: only real changes, at most ~7 per second (every call crosses the bridge).
    if (Math.abs(lvl - s.lastLevel) > 0.04 && now - s.lastLevelAt > 140) { s.lastLevel = lvl; s.lastLevelAt = now; remCall('level', lvl); }
    if (db > s.peakDb) s.peakDb = db;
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

  const startRecording = useCallback(async () => {
    const conn = connRef.current;
    if (!conn) return;
    const { granted } = await Audio.requestPermissionsAsync();
    if (!granted) { remCall('text', -1, 'Ich brauche dein Mikrofon, damit ich dich hören kann.'); return; }
    await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true, staysActiveInBackground: true });
    const { recording } = await Audio.Recording.createAsync(RECORDING as never, (st) => {
      if (st.isRecording && typeof st.metering === 'number') onLevel(st.metering);
    }, 100);
    const uri = recording.getURI();
    if (!uri) { await recording.stopAndUnloadAsync().catch(() => {}); return; }
    const io: DictationIO = {
      send: (msg) => connRef.current?.send(msg) ?? false,
      fileSize: async () => {
        const info = await FileSystem.getInfoAsync(uri);
        return info.exists && typeof (info as { size?: number }).size === 'number' ? (info as { size: number }).size : 0;
      },
      readBase64: (position, length) => FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64, position, length }),
      now: () => Date.now(),
    };
    s.rec = recording; s.uri = uri; s.recStartedAt = Date.now(); s.speechAt = 0; s.peakDb = -160;
    // "rem-" makes the server hand the result to Rem instead of the dock.
    s.upload = new DictationUpload(`rem-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, 'adts', false, io);
  }, [s, remCall, onLevel]);

  /** Mic on exactly while Rem listens; serialized, so on/off never overlap. */
  const syncMic = useCallback(async () => {
    if (s.micBusy) return;
    s.micBusy = true;
    try {
      for (let i = 0; i < 3; i++) {
        const want = wantMic();
        if (want && !s.rec) await startRecording().catch(() => {});
        else if (!want && s.rec) await stopRecording(!!s.speechAt);
        else break;
      }
    } finally { s.micBusy = false; }
  }, [s, wantMic, startRecording, stopRecording]);

  // ── Rem's voice ──────────────────────────────────────────────────────────
  const showState = useCallback(() => {
    remCall('setState', s.playing ? 'speak' : s.server);
  }, [s, remCall]);

  const stopVoice = useCallback(() => {
    s.queue?.stop(); s.queue = null; s.pieces.clear();
    remCall('stop');
    if (s.playing) { s.playing = false; showState(); void syncMic(); }
  }, [s, remCall, showState, syncMic]);

  const queueFor = useCallback((turn: number): SpeechQueue => {
    if (s.queue && s.turn === turn) return s.queue;
    s.queue?.stop(); s.pieces.clear();
    s.turn = turn;
    const load = async (piece: SpeechPiece) => {
      const uri = `${FileSystem.cacheDirectory}${PIECE_PREFIX}${turn}-${piece.seq}.mp3`;
      await FileSystem.writeAsStringAsync(uri, piece.audio, { encoding: FileSystem.EncodingType.Base64 });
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
        if (p && p.text) remCall('speak', { turn, seq, text: p.text, lang: p.lang, envelope: p.envelope, ms: p.ms });
        send('rem:played', { seq });
      },
      onDone: () => { if (s.queue === q) { s.queue = null; s.playing = false; showState(); void syncMic(); } },
      onError: () => { if (s.queue === q) { s.queue = null; s.playing = false; showState(); void syncMic(); } },
    });
    s.queue = q;
    return q;
  }, [s, remCall, send, showState, syncMic]);

  // ── page → here ──────────────────────────────────────────────────────────
  const onPage = useCallback((type: string, payload: Record<string, unknown>): boolean => {
    if (!type.startsWith('rem:')) return false;
    switch (type) {
      case 'rem:needAvatar':
        if (!s.avatarSent) { s.avatarSent = true; remCall('avatar', REM_AVATAR); }
        return true;
      case 'rem:open':
        if (!connRef.current) { remCall('setState', 'sleep'); remCall('text', -1, 'Der Mac ist gerade nicht verbunden.'); return true; }
        // Again from the bubble: listening resumes.
        if (s.open) { s.minimized = false; send('rem:open', { greet: false }); void syncMic(); return true; }
        s.open = true; s.minimized = false;
        activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
        Audio.setAudioModeAsync({ playsInSilentModeIOS: true, staysActiveInBackground: true, shouldDuckAndroid: true }).catch(() => {});
        send('rem:open', { greet: true });
        void syncMic();
        return true;
      case 'rem:close':
        s.open = false; s.minimized = false;
        stopVoice();
        void stopRecording(false);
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
      case 'rem:mic':
        s.muted = payload.muted === true;
        void syncMic();
        return true;
      case 'rem:confirm':
        send('rem:confirm', { id: payload.id, ok: payload.ok === true });
        return true;
      case 'rem:openUrl':
        if (typeof payload.url === 'string') Linking.openURL(/^https?:/.test(payload.url) ? payload.url : `https://${payload.url}`).catch(() => {});
        return true;
      default:
        return true;
    }
  }, [s, remCall, send, stopVoice, stopRecording, syncMic]);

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
        const text = out === 'result' ? (mine.text ?? '').trim() : '';
        if (text) remCall('you', text, true);
        else { remCall('you', '', false); s.server = 'listen'; showState(); void syncMic(); }
      } else if (out === 'restart' && mine.isEnded) mine.finish().catch(() => {});
      return true;
    }
    if (!m.type.startsWith('rem:')) return false;
    const p = m.payload ?? {};
    switch (m.type) {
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
      case 'rem:text': remCall('text', p.turn, p.text); break;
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
  }, [remDev, s, book, remCall, showState, syncMic, queueFor]);

  // ── peers → Rem, while the room is open ──────────────────────────────────
  useEffect(() => {
    const t = setInterval(() => {
      if (!s.open) return;
      for (const d of argsRef.current.peers()) send('rem:peers', { device: d.name, terminals: book.list(d.id, d.name, d.sessionIds) });
    }, PEERS_EVERY_MS);
    return () => clearInterval(t);
  }, [s, send, book]);

  // Reconnect: the server forgot the room — open it again (quietly) and resume an upload.
  useEffect(() => {
    if (!remConn) return;
    return remConn.addStateListener((st) => {
      if (st !== 'connected' || !s.open) return;
      send('rem:open', { greet: false });
      s.pending?.onReconnect();
    });
  }, [remConn, s, send]);

  // Leaving the screen for good.
  useEffect(() => () => {
    s.open = false;
    s.queue?.stop();
    if (s.pump) clearInterval(s.pump);
    s.rec?.stopAndUnloadAsync().catch(() => {});
    deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
  }, [s]);

  /** A new page (WebView recreated): it has no avatar and no room yet. */
  const pageReset = useCallback(() => {
    s.avatarSent = false;
    if (!s.open) return;
    s.open = false;
    stopVoice();
    void stopRecording(false);
    deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    send('rem:close');
  }, [s, stopVoice, stopRecording, send]);

  return { onPage, onServer, pageReset };
}

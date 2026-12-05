# Rem hört zu wie ChatGPT – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Mac decides when the user has finished speaking (Silero VAD) and transcribes live while they speak; the user can hold to talk in the room, on the in-app Rem circle and on a Rem bubble that floats outside the app; barge-in last.

**Architecture:** The phone only streams microphone audio (existing `dictation:*` upload with `rem-` ids). On the server, a `RemListener` per connection decodes it (`AdtsPcm`), runs a Silero VAD sidecar, detects turns (`turns.ts`) and transcribes partials with the dictation Whisper. It sends `rem:partial` and hands the final text to the `RemSession`. The room page shows live text and gets hold gestures. A native `RemOverlay` lives in the dictation-bubble process and talks to the server over its own `?role=rem` WebSocket.

**Tech Stack:** Node/TypeScript server (node:test), Python sidecar (torch + silero-vad in `server/audio/.venv-mlx`), React Native hook + WebView page (`rem-live.js`), Kotlin (AccessibilityService process, JUnit).

**Spec:** `docs/superpowers/specs/2026-12-05-rem-hoeren-design.md`

## Global Constraints

- UI strings German, code comments/names English.
- **Free speech:**
  - Start: VAD prob ≥ 0.5 for ≥ 200 ms, with 300 ms of audio before it.
  - End: 600 ms below 0.35; up to 1.5 s if the live text sounds unfinished.
  - Cap: 60 s.
- **Holding:** releasing ends the utterance immediately (`rem:ptt_end`). Only held audio counts.
- **Live text:** about every 500 ms during speech. Stable pieces are cut at inner pauses ≥ 350 ms.
- **Junk filter:** never hand Rem utterances with < 0.4 s of speech, no words, or known Whisper hallucinations.
- **Anti-goal:** outside the room Rem never listens unless held.
- **One recorder per process:** Rem bubble and dictation bubble share it.
- Silero runs in its own sidecar `server/audio/rem_vad_sidecar.py`, never inside the Whisper process.
- **Barge-in:** trigger only at prob ≥ 0.7 for ≥ 300 ms, plus live text that is not Rem's own sentence. Stays off until echo is measured on the Fold.
- **Process rules for me:**
  - Never restart the TMS server myself.
  - APKs only via CI tag.
  - Never write out the yes/no prompt pattern.
  - Work surfaces matte (no glass).

## Review Focus

1. **Connection drops mid-utterance:** after resume, the final text arrives exactly once (Task 3 test `resume after reconnect delivers one final`).
2. **Short accidental hold** (< 300 ms) or a hold with only noise: no utterance, no "nicht verstanden" reply (Task 3 test `short ptt is dropped silently`).
3. **Silero sidecar missing or crashed:** listening falls back to the energy rule (`hasSpeech`/`quietFrom`) and logs once. Rem keeps working (Task 3 test `vad failure falls back to energy`).
4. **Room and overlay connected at the same time:**
   - A held overlay never opens the room's mic.
   - Announcements are spoken once, on the overlay only while the app is in the background.
   - Test: Task 4 `second connection does not double announcements`.
5. **Rem's own voice right after she stops** (free mode) must not become an utterance. The mic opens only after playback has ended. Test: Task 6 `mic plan stays off while playing`.

---

## Phase 1 — Listening on the Mac (server update only)

### Task 1: Silero VAD sidecar + client

**Files:**
- Create: `server/audio/rem_vad_sidecar.py`
- Create: `server/src/rem/vad.ts`, test `server/src/rem/vad.test.ts`
- Modify: `server/audio/requirements-mlx.txt` (or the file the venv setup installs from — find it with `grep -rn "mlx-whisper" server/`), adding `silero-vad`

**Interfaces:**
- Produces:
  - `class VadSidecar { probs(stream: string, pcm: Float32Array): Promise<number[]>; reset(stream: string): void; dispose(): void }`
  - one probability per 512-sample frame (32 ms at 16 kHz)
  - `VAD_FRAME = 512`
  - `vadAvailable(): boolean`
- Wire protocol (JSON lines over stdin/stdout):
  - `{"id","stream","pcm":<base64 int16 LE>}` → `{"id","probs":[…]}`
  - `{"op":"reset","stream"}`
  - Remainders < 512 samples are kept per stream for the next call.

- [ ] Step 1: Install `silero-vad` into `server/audio/.venv-mlx` (the user approved it 2026-12-05): `server/audio/.venv-mlx/bin/python3 -m pip install silero-vad`. Expected: `Successfully installed silero-vad-…`.
- [ ] Step 2: Write `vad.test.ts`, skipped when `!vadAvailable()`:
```ts
test('Silero: echte Fold-Aufnahme — Sprache im Satz hoch, Raumrauschen niedrig', async () => {
  // real Fold audio stays OUT of git (user's voice + bystanders): read ~/.tms-terminal/dictation-captures/*rem-mx9qscsoom3g84.wav, skip if absent
  const p = await vad.probs('t', samples);
  const at = (s: number) => Math.max(...p.slice(Math.floor(s * 1000 / 32), Math.floor((s + 0.5) * 1000 / 32)));
  assert.ok(at(8.0) > 0.5, 'erster Satz');          // speech burst ~7.8–9.6 s
  assert.ok(at(3.0) < 0.35, 'Rauschen davor');
});
test('Rest unter 512 Samples wird für den nächsten Aufruf gehalten', async () => { /* 700 samples → 1 prob, +324 → 1 more */ });
```
- [ ] Step 3: Run `node --require ts-node/register --test src/rem/vad.test.ts`. Expected: FAIL (module missing).
- [ ] Step 4: Implement the sidecar:
  - `load_silero_vad()` once.
  - Per stream: `model` state via `reset_states` and a remainder buffer.
  - Start it lazily from `vad.ts` like `whisper-sidecar.ts` (same `VENV_PYTHON` resolution).
  - Restart once on crash. Calls in flight reject with `Error('vad down')`.
- [ ] Step 5: Run the tests. Expected: PASS.
- [ ] Step 6: Commit `feat(rem): Silero VAD sidecar`.

### Task 2: Turn detector (pure)

**Files:**
- Create: `server/src/rem/turns.ts`, test `server/src/rem/turns.test.ts`

**Interfaces:**
- Produces:
  - `createTurns(o?: { startProb=0.5, startMs=200, endProb=0.35, endMs=600, unfinishedMs=1500, capMs=60000, padMs=300 })`
  - returns `{ feed(probs: number[], atMs: number): TurnEvent[]; setText(t: string): void; endNow(atMs: number): TurnEvent[]; reset(): void }`
  - `type TurnEvent = { type: 'start'; fromMs: number } | { type: 'end'; atMs: number; by: 'pause' | 'cap' | 'ptt' }`
  - `fromMs` = start minus `padMs`, never < 0.
- Produces: `isUnfinished(text: string): boolean`. True if:
  - there is no `.?!` at the end, or
  - the last word is in `und|aber|oder|äh|ähm|also|weil|dass|wenn|denn|sondern|bzw`.

- [ ] Step 1: Tests:
```ts
test('Start nach 200 ms über 0,5, mit 300 ms Vorlauf', …);          // 0.9 from frame 40 → start fromMs = 40*32-300
test('Ende nach 600 ms unter 0,35', …);                            // by:'pause'
test('unfertiger Text verlängert auf 1,5 s', …);                   // setText('Und dann') → no end at 600 ms, end at 1500 ms
test('kurze Spitzen (< 200 ms) starten nichts', …);
test('Kappe 60 s', …);                                             // by:'cap'
test('endNow beendet sofort (Halten losgelassen)', …);             // by:'ptt'
test('isUnfinished', () => { assert.equal(isUnfinished('Was läuft bei Improve LP?'), false); assert.equal(isUnfinished('Schau mal bei und'), true); assert.equal(isUnfinished('ähm'), true); });
```
- [ ] Step 2: Run, expected FAIL. Step 3: Implement. Step 4: Run, expected PASS.
- [ ] Step 5: Commit `feat(rem): turn detector`.

### Task 3: RemListener (stream → partials → utterance)

**Files:**
- Create: `server/src/rem/listener.ts`, test `server/src/rem/listener.test.ts`

**Interfaces:**
- Consumes:
  - `PcmStream`/`AdtsPcm` (`audio/adts-pcm.ts`)
  - `VadSidecar` (Task 1), `createTurns` (Task 2)
  - `findPauses`, `hasSpeech`, `speechAbove`, `encodeWav` (`audio/dictation.segment.ts`)
- Produces `class RemListener`:
  - Constructor `(deps: { openPcm(): PcmStream; vad: Pick<VadSidecar,'probs'|'reset'> | null; transcribe(samples: Float32Array): Promise<string>; fix(t: string): string; send(m: { type: string; payload: Record<string, unknown> }): void; heard(text: string): void; log(m: string): void; now(): number })`
  - `handle(msg): boolean`. Takes `dictation:start|chunk|end|cancel|resume` whose id starts with `rem-`, plus `rem:ptt_end {id}`.
  - `dispose()`
- Mode comes from the `dictation:start` payload `mode: 'free' | 'ptt'`.
  - Default `'ptt'` for apps ≤ v1.163.2, which only stream after their own speech start.
  - `dictation:end` acts like `ptt_end`.
- Sends:
  - `dictation:ack {id, bytes}` after every chunk (same contract as `DictationManager`, the phone upload depends on it)
  - `rem:partial {utt: number, text: string, final: boolean}`
  - `rem:speech_started {utt}` and `rem:speech_stopped {utt}`
- `heard(text)` is called once per kept utterance.
- Junk list `JUNK_RE`: `/untertitel|vielen dank fürs zuschauen|bis zum nächsten mal|copyright|♪/i`.
- Partial loop:
  - Every 500 ms while speech is open: transcribe `[uttStart, now]`.
  - Once a piece before an inner pause ≥ 350 ms is transcribed, it is fixed and not redone.
  - `partial = fixed + tail`.
- Log one line per utterance: `[rem] heard … (speech Xs, end by pause|ptt|cap, partials n, final +ms)`.

- [ ] Step 1: Tests (fake `openPcm` delivering prepared Float32 arrays, fake `vad` returning scripted probs, fake `transcribe` returning by length):
```ts
test('Freisprechen: Teiltexte vor dem Satzende, dann genau ein final und heard()', …);
test('Halten: rem:ptt_end beendet sofort, final ≤ eine Transkription später', …);
test('short ptt is dropped silently', …);            // 250 ms held → no heard(), no partial final text
test('Halluzination „Untertitel der Amara.org-Community“ wird verworfen', …);
test('resume after reconnect delivers one final', …); // end sent twice / resume → heard() called once
test('vad failure falls back to energy', …);          // vad.probs rejects → hasSpeech-based turns, one log line
test('ack nach jedem chunk', …);
```
- [ ] Step 2: Run, expected FAIL. Step 3: Implement. Step 4: Run, expected PASS.
- [ ] Step 5: Commit `feat(rem): listener — live partials, server-side end of turn`.

### Task 4: Wiring + `?role=rem` connection

**Files:**
- Modify: `server/src/rem/hub.ts`
  - `createRemConnection` gets a `listener` per connection (deps `listener?`, default real).
  - `dictation()` from the old path is removed. `heard → session.hear` only while open.
  - Add `rem:ptt_end` handling.
  - Add `background: boolean` to `rem:open` (overlay sessions).
- Modify: `server/src/websocket/ws.handler.ts:1012-1013`
  - `rem-` dictation messages go to `rem.handle` before `handleDictationMessage`.
- Create: `server/src/rem/connection.ts`
  - `isRemRequest(url)`
  - `handleRemConnection(ws, ip)`: lean socket like `createDictationConnectionHandler`, with rate limiter, error listener, auth as today.
- Modify: `server/src/websocket/ws.server.ts` (route `role=rem`)
- Test: `server/src/rem/hub.test.ts`, `server/src/rem/connection.test.ts`

**Interfaces:**
- Produces:
  - `rem:open {greet?: boolean, background?: boolean}`
  - `background` sessions speak announcements only when no foreground room is open (`openRooms`).
- Produces: `handleRemConnection(ws: WebSocket, ip: string): void`

- [ ] Step 1: Tests:
```ts
test('rem-Diktat geht an den Listener, normales Diktat nicht', …);
test('rem:ptt_end erreicht den Listener', …);
test('second connection does not double announcements', …);   // room open + background → announce only to room
test('role=rem: Verbindung ohne Token wird abgewiesen', …);
```
- [ ] Step 2: FAIL. Step 3: Implement. Step 4: PASS. Then run the full `npm test` and expect it green.
- [ ] Step 5: Commit `feat(rem): listener wiring, role=rem socket`.

### Task 5: Test bench with real Fold recordings

**Files:**
- Create: `server/scripts/rem-listen-e2e.ts`
  - Starts the hub and listener on test port 8798 (`TMS_REM_HISTORY` set, never a full server).
  - Converts the wav fixtures to ADTS with ffmpeg.
  - Streams them in real time in `free` and `ptt` mode.
  - Prints timings.
- Audio: the local captures `~/.tms-terminal/dictation-captures/*rem-*.wav` (never committed — user's voice and bystanders).

- [ ] Step 1: Run `npx ts-node --transpile-only scripts/rem-listen-e2e.ts`. Expected output, with numbers:
  - 17-s recording: first `rem:speech_stopped` ≤ 1.0 s after the first sentence ends (~9.6 s)
  - first partial before it
  - final ≤ 0.8 s after stop
  - no start in the first 7 s
  - ptt: release → final ≤ 0.6 s
- [ ] Step 2: If a number misses, tune the Task 2 defaults (ledger ruling), rerun Tasks 2+3 tests.
- [ ] Step 3: Commit `test(rem): listening bench on real Fold audio`.
- [ ] Step 4: Push, tell the user `tms-terminal update` brings it (server-only). The app keeps working via the `ptt` default.

## Phase 2 — Room: live text, continuous stream, hold the orb

### Task 6: Mic plan (pure) + hook

**Files:**
- Create: `mobile/src/season2/rem/micPlan.core.mjs` (+ `.d.mts`), test `mobile/scripts/rem-mic.test.mjs`
- Modify: `mobile/src/season2/rem/useRemLive.ts`
  - Records by plan.
  - `free` begins the upload at recording start.
  - Rotates the recording after 30 s without `rem:speech_started`.
  - Holding sends `mode:'ptt'` and on release `rem:ptt_end`.
  - `rem:partial` → `remCall('you', text, final)`.
  - The phone VAD only drives the level bars.

**Interfaces:**
- Produces: `micPlan({ open, minimized, muted, playing, server, connected, holding }) → 'off' | 'free' | 'ptt'`
  - `holding` wins over everything except `!connected`.
  - Outside the room (`!open || minimized`) it is never `free`.
- Page → RN: `rem:hold {down: boolean, where: 'orb' | 'circle'}`
- RN → page: `remCall('you', text, final)` (exists), `remCall('holding', bool)`

- [ ] Step 1: Tests:
```js
test('mic plan stays off while playing', …);            // free never while playing or server think/speak
test('Halten gewinnt, auch minimiert und stumm', …);
test('außerhalb des Raums nie frei', …);
```
- [ ] Step 2: FAIL. Step 3: Implement core + hook. Step 4: PASS, mobile `tsc` clean.
- [ ] Step 5: Commit `feat(rem): mic plan — continuous stream in the room, hold to talk`.

### Task 7: Room page — hold the orb, live text

**Files:**
- Modify: `mockups/season2/rem-live/rem-live.js` (live part)
  - Orb `pointerdown`, then after 250 ms `out('hold',{down:true,where:'orb'})`.
  - Release sends `down:false`. A shorter press stays a tap (today's behavior).
  - Show the "Halten zum Sprechen" hint once (`localStorage rem-hold-hint`).
  - `RemRoom.you(text, final)` shows the text grey until final.
  - Add `RemRoom.holding(on)` (orb glow).
- Modify: `mockups/season2/rem-live/rem-live.css`
- Test: `mobile/scripts/webview-rem.test.mjs` (CDP touch, as in v1.163.1)
- Then: `npm run build:season2`

- [ ] Step 1: Tests:
```js
test('Orb halten → rem:hold down, loslassen → up; kurzer Tipp bleibt Tipp', …);
test('Live-Text: you(…, false) grau, you(…, true) hell', …);
```
- [ ] Step 2: FAIL. Step 3: Implement + build. Step 4: PASS. Run the full mobile suite.
- [ ] Step 5: Commit, then release `vX.Y.0` via `release.sh minor` equivalent: bump + workflow notes + tag, watch CI.

## Phase 3 — Rem circle in the app

### Task 8: Click mockup (gate)

- [ ] Add to the rem-live demo on the real liquid-deck page:
  - hold the circle
  - speech bubble with your live words, then Rem's answer
  - countdown bar with ✕
- [ ] Serve it via Tailscale.
- [ ] Ask the user once ("passt so?"). Build Task 9 only after "passt".

### Task 9: Circle hold + speech bubble

**Files:**
- Modify: `rem-live.js` + `.css`
  - Circle: `pointerdown` 250 ms → `out('hold',{down:true,where:'circle'})`. This coexists with dragging, since a move > 8 px before 250 ms cancels the hold.
  - New `.rl-say` bubble anchored to the circle side away from the screen edge.
  - `RemRoom.say({you?, rem?, final?})`
  - Confirm bar `RemRoom.confirm` renders at the bubble when the room is closed.
- Modify: `useRemLive.ts`
  - A circle hold with the room closed sends `rem:open {greet:false, background:true}` once.
  - Speech pieces outside the room go to `say`.
- Test: `webview-rem.test.mjs`
  - `Kreis halten spricht, kurzes Ziehen verschiebt, Tipp öffnet`
  - `Sprechblase zeigt Live-Text und Rems Antwort, blendet 4 s danach aus`
- [ ] TDD as above, then commit + release.

## Phase 4 — Rem everywhere (Android overlay)

### Task 10: Pure Kotlin rules + speech queue

**Files:**
- Create in `mobile/android/app/src/main/java/com/tms/terminal/rem/`:
  - `RemRules.kt`: `visible(enabled, appForeground, snoozedUntil, now)`, `micOwner(dictationRecording, remHolding)`
  - `RemSpeechQueue.kt`: ordered play, `onPlayed(seq)` callback, `stop()`
- Tests in `src/test/java/com/tms/terminal/rem/`:
  - `RemRulesTest`
  - `RemSpeechQueueTest` (out-of-order arrival plays in seq order; `last` empties; stop drops the rest)
- [ ] TDD; run `cd mobile/android && ./gradlew testReleaseUnitTest --tests '*Rem*'`. Expected: PASS. Then commit.

### Task 11: RemSocket + RemOverlay in the bubble process

**Files:**
- Create:
  - `rem/RemSocket.kt`: OkHttp like `DictationSocket`, `?role=rem`, reconnect with backoff, `rem:open {background:true}` on connect.
  - `rem/RemOverlay.kt`:
    - circle with `rem_face.png` from the app assets
    - speech bubble, countdown bar
    - gestures tap/hold/drag/sleep target, modeled on `BubbleOverlay.setupCircleTouch`
  - `rem/RemPlayer.kt`: MediaPlayer over base64 mp3 temp files, driven by `RemSpeechQueue`
- Modify:
  - `bubble/DictationBubbleService.kt`
    - Owns the `RemOverlay`.
    - Hold → `BubbleRecorder` + `DictationUploadK` with `rem-` id + `mode:'ptt'`; release → `rem:ptt_end`.
    - The mic is shared per `RemRules.micOwner`.
    - Foreground app tracking comes from accessibility events (package of the active window).
  - `bubble/BubbleConfig.kt` + `DictationConfigProvider.kt`: `remEverywhere`, `remAnnounce` (default true)
  - `bubble/DictationBubbleModule.kt`: `setRemEverywhere(Boolean)`, `setRemAnnounce(Boolean)`
- [ ] Build `./gradlew assembleRelease` locally only for compile (the APK comes via CI). Commit.

### Task 12: Settings toggles

**Files:**
- Modify: the settings page in `mockups/season2/liquid-deck` (Bubble tab), adding "Rem überall" and "Meldungen vorlesen".
- Modify: `bridge.js` plus the handler in `SeasonTwoWebRoot.tsx`, which calls `DictationBubbleModule`. Keep the bridge names in sync at all 3 places.
- Test: `webview-*` test for the two switches (they send `rem:setting`).
- [ ] TDD, build, full suites, commit, release. Then ask the user for a Fold test:
  - the bubble outside the app
  - holding
  - an answer by voice
  - an announcement

## Phase 5 — Barge-in (only after measuring)

### Task 13: Native recorder with echo cancellation

**Files:**
- Create: `mobile/android/app/src/main/java/com/tms/terminal/rem/RemMicModule.kt` (RN module)
  - `AudioRecord` with `VOICE_COMMUNICATION` and `AcousticEchoCanceler` where available
  - AAC-ADTS 16 kHz into a growing file like expo-av
  - Events: `level` (dBFS), `uri`
- Modify: `useRemLive.ts` to use `RemMicModule` on Android when present, falling back to expo-av.
- [ ] Measure on the Fold:
  - Rem speaks, the mic records.
  - The server log `[rem] echo probe` shows VAD prob during her speech.
  - Gate: mean prob < 0.2 and no `start` across 3 answers.
- [ ] Commit, ledger the measurement.

### Task 14: Interrupt

**Files:**
- Modify:
  - `terminals.ts`: export `likeness`
  - `listener.ts`: while the session speaks, `start` with prob ≥ 0.7 for ≥ 300 ms and a partial not similar to the playing piece (`likeness` < 0.5) → `onInterrupt()`
  - `session.ts`: `interrupt()` aborts the turn and stores only the played pieces' text
  - hub: `rem:interrupt` → phone stops playback
- Tests:
  - `listener.test.ts`: `Ins-Wort-fallen nur bei echter Sprache, nicht bei Rems Echo`
  - `session.test.ts`: `Unterbrechung merkt nur Gesagtes`
- [ ] TDD, full suites, enable only if Task 13's gate passed, release.

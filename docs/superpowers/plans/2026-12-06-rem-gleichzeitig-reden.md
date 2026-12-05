# Rem: gleichzeitig reden — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native — user rule: implement myself). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rem reacts like a person when he talks over her (keeps going on "mhm", says "Oh – sorry, sag du." on a real interruption), drops her own "mhm/ah/lachen" into his pauses, and plays real sounds instead of read-out "Haha…".

**Architecture:** A clip library (her voice, many variants per kind) lives on the Mac and is preloaded on the phone at room open; the Mac's ears classify his overlap from partial text + voice and send tiny `rem:duck` / `rem:clip` messages, so reactions never wait for the LLM or TTS. Backchannels in his pauses come from a short Qwen classification. The live TTS is swapped later by the voice bake-off; nothing here depends on which TTS wins.

**Tech Stack:** server TypeScript (node:test), Android Kotlin (RemMicModule), React Native hook (useRemLive), Python sidecar for clip building.

**Spec:** `docs/superpowers/specs/2026-12-06-rem-gleichzeitig-reden-design.md`

## Global Constraints
- UI strings German, code comments English; tests in German names like the existing ones.
- Never restart the TMS server myself; APKs only via CI tag push.
- Duck ≤ 300 ms after his speech starts over hers (Mac side); reaction clip ≤ 700 ms.
- Backchannel at most every 5 s, only in his pauses ≥ 350 ms, only after ≥ 4 s of his speech in the utterance, never in hold-to-talk, never for terminal commands.
- No clip twice in a row of the same kind.

## Review Focus
1. Her own echo or a stranger's voice over her → must not duck forever or trigger "sorry" (duck released on NOT_HIM / echo / 1.5 s without decision) — test in Task 3.
2. "Ja, genau, aber …" (ack words then content) → is a real interruption, not an ack — test in Task 1.
3. Clip arrives before the phone has it loaded → silently skipped, no crash — test in Task 4 (hook test) / guarded in Kotlin.
4. Interruption while only the filler ("Hmm, Moment.") plays → existing carry logic still joins his words; clip still plays — test in Task 3.
5. Room minimized / closed → no clips, no backchannels — test in Task 5.

---

### Task 1: Overlap classifier (`text.ts`)
**Files:** Modify `server/src/rem/text.ts`; Test `server/src/rem/text.test.ts`
**Produces:** `export type Overlap = 'ack' | 'laugh' | 'stop' | 'talk' | 'unsure'; export function overlapKind(text: string): Overlap`
- [ ] Test `overlapKind`: „mhm“, „ja ja“, „genau“, „okay, stimmt“, „ah krass“ → ack; „haha“, „hihi“ → laugh; „warte mal“, „Stopp“, „Moment“, „nein nein“ → stop; „Ja, genau, aber mach das anders“ → talk; „Was meinst du damit?“ → talk; „Pinterest“ → unsure; „“ → unsure.
- [ ] Implement: word set ACK (mhm hm hmm ja jaja jap jo genau okay ok stimmt richtig ah aha achso klar sicher cool nice krass echt wow oh), LAUGH /^(ha|hi|he)+$/; STOP first word (warte stopp stop moment halt nein sekunde momentchen); ≥ 3 words with any non-ACK word → talk; 1–2 non-ACK → unsure.
- [ ] Run `node --require ts-node/register --test src/rem/text.test.ts` → pass; commit.

### Task 2: Clip library (`clips.ts`)
**Files:** Create `server/src/rem/clips.ts`, `server/src/rem/clips.test.ts`
**Produces:**
- `export type ClipKind = 'sorry' | 'go_on' | 'what' | 'mhm' | 'ah' | 'laugh' | 'giggle' | 'wow' | 'oh_no' | 'aww' | 'sigh' | 'gasp' | 'pant' | 'hum' | 'moan_soft' | 'moan' | 'moan_intense'`
- `export interface Clip { id: string; kind: ClipKind; text: string; ms: number; file: string }`
- `export class ClipLibrary { constructor(dir = ~/.tms-terminal/rem-voice/clips); load(): void; pick(kind: ClipKind): Clip | null; all(): Clip[]; audio(id: string): Buffer | null }`
- index file `<dir>/index.json` = `Clip[]` (file relative to dir, 16-bit WAV).
- [ ] Tests: loads index; `pick` never returns the same id twice in a row when the kind has ≥ 2; unknown kind → null; missing dir → empty, no throw.
- [ ] Implement; run tests; commit.

### Task 3: Ears decide the overlap (`listener.ts`)
**Files:** Modify `server/src/rem/listener.ts`; Test `server/src/rem/listener.test.ts`
**Consumes:** `overlapKind` (Task 1). **Produces:** deps `duck?(on: boolean): void`, `interrupt?(why: 'stop' | 'talk'): void`, `react?(kind: 'laugh'): void`.
- [ ] Tests (existing `voiceFake` harness): speech starting over her voice → `duck(true)` once; partial „mhm ja“ → `duck(false)`, no interrupt, final not answered (log „backchannel“); partial „warte“ → `interrupt('stop')`; partial „Ja genau aber mach das anders“ (voice ≥ HIM) → `interrupt('talk')`; voice < NOT_HIM → `duck(false)`, no interrupt; echo-dropped utterance → `duck(false)`; no decision 1.5 s after his speech ended → `duck(false)`; partial „haha“ → `react('laugh')` + `duck(false)`.
- [ ] Implement: duck at the first partial/VAD start with `u.over` set; replace the two-words rule in the partial and final paths by `overlapKind` (talk/stop cut, ack/laugh release); a 1.5 s release timer per utterance.
- [ ] Run listener tests + whole rem suite; commit.

### Task 4: Session + hub send clips (`session.ts`, `hub.ts`, `speaking.ts`)
**Files:** Modify those three; Tests `session.test.ts`, `hub.test.ts`, `speaking.test.ts`
**Consumes:** `ClipLibrary` (Task 2), listener deps (Task 3).
**Produces (wire):** `rem:clips {clips: Array<{id, kind, text, ms, audio}>}` once per room open per connection; `rem:clip {id}`; `rem:duck {on: boolean}`. `SpeechTracker.clip(text: string, ms: number)` marks her as speaking. `session.interrupt(why: 'stop' | 'talk' = 'talk')`, `session.react(kind: ClipKind): boolean`.
- [ ] Tests: open sends `rem:clips`; interrupt('talk') sends `rem:interrupt` then `rem:clip` of kind sorry/go_on (sorry at most once per 3 min, else go_on); interrupt('stop') → kind what; `react` while closed/minimized → false, nothing sent; tracker `now()` returns the clip text during its ms.
- [ ] Implement; wire listener deps in hub (`duck` → send `rem:duck`, `react` → session.react); run suite; commit.

### Task 5: Backchannels in his pauses
**Files:** Modify `listener.ts` (pause event), `session.ts`, `llm.ts`; Tests in `listener.test.ts`, `session.test.ts`, `llm.test.ts`
**Produces:** listener dep `pause?(partial: string, spokeMs: number): void`; `llm.backchannelKind(model, context, partial, signal): Promise<'none' | 'mhm' | 'ah' | 'laugh' | 'wow' | 'oh_no' | 'aww'>` (timeout 700 ms → 'none'); `session.backchannel(partial)`.
- [ ] Tests: pause event only after ≥ 4 s speech and ≥ 350 ms silence, free mode, not over her voice; session plays at most one per 5 s; skips when `forwardIntent`/`showIntent` match; plays nothing if he spoke again before the answer (listener `speakingNow()` false check); model 'none' → nothing.
- [ ] Implement; run suite; commit.

### Task 6: Phone plays clips and ducks (`RemMicModule.kt`, `useRemLive.ts`)
**Files:** Modify `mobile/android/.../rem/RemMicModule.kt`, `mobile/src/season2/rem/useRemLive.ts`; Test `mobile/scripts/rem-clips.test.mjs` (pure helper `clipCache.core.mjs`: which clips to (re)load given known ids)
**Consumes:** wire messages of Task 4.
**Produces:** Kotlin `voiceVolume(v: Double)` (all players), clips loaded via existing `voiceLoad` (file written to cache dir), played via `voicePlay`; never released between plays (`voicePlay` re-prepares if path changed).
- [ ] Test helper: new ids loaded, known ids skipped, removed ids released.
- [ ] Implement; `rem:duck` → volume 0.25/1.0; `rem:clip` → play if loaded (else skip with phoneLog once); typecheck + mobile tests; commit.

### Task 7: Real sounds in her answers
**Files:** Modify `server/src/rem/text.ts` (`soundOf` → `soundKind(direction): ClipKind | null`), `session.ts` (a sound part plays a clip instead of synthesized text when the library has the kind; else today's text fallback); persona list of sounds matches the kinds.
- [ ] Tests: `*lacht leise*` → giggle, `*stöhnt*` → moan, `*stöhnt heftig*` → moan_intense, `*seufzt*` → sigh; session sends the clip audio as a `rem:speech` piece with the clip text when available.
- [ ] Implement; run suite; commit.

### Task 8: Voice bake-off + clip builder (spike, then keep the builder)
**Files:** lab `~/Developer/rem-voice-lab` (throwaway); keep `server/audio/rem_clips_build.py` + `server/audio/rem_clips.json` (kinds → German lines/tags per model).
- [ ] Bake-off: Qwen3-TTS, OGG TTS, OmniVoice, Fish S2-Pro, Fish Drama 3 — same 10 German lines (laugh, giggle, sigh, wow, oh nein, mitfühlend, moan soft/intense, „Oh – sorry, sag du.“) cloned from `ref.wav`; measure RTF + first audio on M4 Max; Whisper back-check; page with players for him.
- [ ] He picks by ear; builder renders ≥ 3 variants per kind with the winner into the clip dir + index.json.
- [ ] Commit builder + line list.

### Task 9: Release + field measurement
- [ ] Server tests, mobile tests, page tests green; bump app version, release via tag; he runs `tms-terminal update`.
- [ ] Log check after his test: duck ms, reaction ms, backchannels/min, first words.

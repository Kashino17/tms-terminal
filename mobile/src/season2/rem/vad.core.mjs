/**
 * Rem Live: when does the user start and stop talking? Fed with the recorder's
 * metering (dBFS, about every 100 ms). Android reports the PEAK of each window,
 * so a quiet room already reads −45…−35 dB — fixed thresholds took that for
 * endless speech. So the detector learns the room: `floor` follows the noise
 * while nobody talks (down fast, up slowly), an utterance starts after
 * minSpeechMs at floor+startMargin, and ends after endSilenceMs below a level
 * between the noise and the voice heard in this utterance (a breath is shorter).
 * No smoothing of the samples themselves: short loud spots are syllables.
 * Pure: the same file runs in React Native and in the tests.
 */
export function createVad({ startMargin = 10, endSilenceMs = 900, minSpeechMs = 250, minStartDb = -55 } = {}) {
  /** Before anything was heard: assume a typical phone room (Android peak metering). */
  const FLOOR_GUESS = -45;
  /** How fast the floor climbs towards a louder room (ms time constant). */
  const RISE_MS = 2000;
  let floor = null;
  let speech = null;
  let speaking = false;
  let loudSince = -1;
  let quietSince = -1;
  let lastT = -1;
  const startDb = () => Math.max(floor + startMargin, minStartDb);
  // Ends below 40 % of the way from the noise up to the voice (at least 4 dB above the noise).
  const contDb = () => floor + Math.max(4, (speech - floor) * 0.4);
  return {
    /** @returns {'speech-start'|'speech-end'|null} */
    feed(db, t) {
      // −160 and the like: the recorder had nothing yet (Android's first reading). No information.
      if (!(db > -100)) return null;
      // Each sample stands for the time up to the next one.
      const step = lastT < 0 ? 100 : Math.max(1, t - lastT);
      lastT = t;
      if (floor === null) floor = Math.min(db, FLOOR_GUESS);
      if (db < floor) floor += (db - floor) * 0.5;
      if (!speaking) {
        const loud = db >= startDb();
        if (!loud) floor += (Math.max(db, floor) - floor) * Math.min(1, step / RISE_MS);
        if (loud) {
          if (loudSince < 0) loudSince = t;
          if (t - loudSince + step >= minSpeechMs) { speaking = true; speech = db; quietSince = -1; return 'speech-start'; }
        } else loudSince = -1;
        return null;
      }
      if (db >= contDb()) { quietSince = -1; if (db > speech - 6) speech += (db - speech) * 0.2; return null; }
      if (quietSince < 0) quietSince = t;
      if (t - quietSince + step >= endSilenceMs) { speaking = false; loudSince = -1; quietSince = -1; return 'speech-end'; }
      return null;
    },
    get speaking() { return speaking; },
    /** The learned room noise and the last voice level, for the server log (rounded dB). */
    stats() { return { floor: floor === null ? null : Math.round(floor), speech: speech === null ? null : Math.round(speech) }; },
    /** A new recording: the room is still the same, so the learned floor stays. */
    reset() { speaking = false; loudSince = -1; quietSince = -1; lastT = -1; },
  };
}

/**
 * Is the room's microphone on? While Rem listens — and while her head sleeps
 * (LM Studio off), so the next sentence tries again — never while she talks,
 * and never while the room is minimized to its bubble.
 */
export function micWanted({ open, muted, playing, server, connected, minimized = false }) {
  // Minimized to the bubble: the phone has ONE recorder — Rem must leave it to the terminal dictation.
  return !!(open && !minimized && !muted && !playing && connected && (server === 'listen' || server === 'sleep'));
}

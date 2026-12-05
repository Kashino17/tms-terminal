/**
 * Rem Live: when does the user start and stop talking? Fed with the recorder's
 * metering (dBFS, about every 100 ms). An utterance starts after minSpeechMs
 * above startDb (a click or a cough is shorter) and ends after endSilenceMs
 * below the (lower) continue level — a breath inside a sentence is shorter.
 * Pure: the same file runs in React Native and in the tests.
 */
export function createVad({ startDb = -45, endSilenceMs = 900, minSpeechMs = 250 } = {}) {
  // Once speaking, softer syllables still count as speech (hysteresis).
  const contDb = startDb - 8;
  let speaking = false;
  let loudSince = -1;
  let quietSince = -1;
  let lastT = -1;
  return {
    /** @returns {'speech-start'|'speech-end'|null} */
    feed(db, t) {
      // Each sample stands for the time up to the next one.
      const step = lastT < 0 ? 100 : Math.max(1, t - lastT);
      lastT = t;
      if (!speaking) {
        if (db >= startDb) {
          if (loudSince < 0) loudSince = t;
          if (t - loudSince + step >= minSpeechMs) { speaking = true; quietSince = -1; return 'speech-start'; }
        } else loudSince = -1;
        return null;
      }
      if (db >= contDb) { quietSince = -1; return null; }
      if (quietSince < 0) quietSince = t;
      if (t - quietSince + step >= endSilenceMs) { speaking = false; loudSince = -1; quietSince = -1; return 'speech-end'; }
      return null;
    },
    get speaking() { return speaking; },
    reset() { speaking = false; loudSince = -1; quietSince = -1; lastT = -1; },
  };
}

/**
 * Is the room's microphone on? While Rem listens — and while her head sleeps
 * (LM Studio off), so the next sentence tries again — never while she talks.
 */
export function micWanted({ open, muted, playing, server, connected }) {
  return !!(open && !muted && !playing && connected && (server === 'listen' || server === 'sleep'));
}

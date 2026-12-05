/**
 * Rem Live: when does the user start and stop talking? Fed with the recorder's
 * metering (dBFS, about every 100 ms). Android reports the PEAK of each window,
 * so a quiet room already reads −45…−35 dB — fixed thresholds took that for
 * endless speech. So the detector learns the room: `floor` is a low percentile
 * of the recent readings while nobody talks, an utterance starts after
 * minSpeechMs at floor+startMargin, and ends after endSilenceMs below a level
 * between the noise and the voice heard in this utterance (a breath is shorter).
 * No smoothing of the samples themselves: short loud spots are syllables.
 * Pure: the same file runs in React Native and in the tests.
 */
export function createVad({ startMargin = 10, endSilenceMs = 900, minSpeechMs = 250, minStartDb = -55 } = {}) {
  /** The room's noise = this percentile of the last NOISE_N readings without speech. */
  const NOISE_N = 40;
  const NOISE_PCT = 0.3;
  /** Readings needed before anything can start (the first half second only learns the room). */
  const WARMUP = 5;
  const noiseRing = [];
  let floor = null;
  let speech = null;
  let speaking = false;
  let loudSince = -1;
  let quietSince = -1;
  let lastT = -1;
  const startDb = () => Math.max(floor + startMargin, minStartDb);
  // Ends below 40 % of the way from the noise up to the voice (at least 4 dB above the noise).
  const contDb = () => floor + Math.max(4, (speech - floor) * 0.4);
  function learn(db) {
    noiseRing.push(db);
    if (noiseRing.length > NOISE_N) noiseRing.shift();
    const sorted = [...noiseRing].sort((a, b) => a - b);
    floor = sorted[Math.floor(sorted.length * NOISE_PCT)];
  }
  return {
    /** @returns {'speech-start'|'speech-end'|null} */
    feed(db, t) {
      // −160 / −90: the recorder or its encoder had nothing yet (Android's first readings). No information.
      if (!(db > -85)) return null;
      // Each sample stands for the time up to the next one.
      const step = lastT < 0 ? 100 : Math.max(1, t - lastT);
      lastT = t;
      if (!speaking) {
        // A percentile, not "follow every dip": single low readings in a loud room must not drag the floor down.
        learn(db);
        if (noiseRing.length < WARMUP) return null;
        if (db >= startDb()) {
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
    /** A new recording: the room is still the same, so the learned noise stays. */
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

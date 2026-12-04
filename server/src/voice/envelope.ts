/**
 * Mouth movement for a spoken sentence: loudness every `stepMs`, scaled so
 * normal speech reaches 1. The phone plays the sound natively and the avatar
 * page cannot listen to it, so the server ships this curve with each piece.
 */

/** Below this level (RMS of full scale) there is nothing worth opening the mouth for. */
const FLOOR = 0.02;

export function lipEnvelope(pcm: Buffer, rate: number, stepMs = 20): number[] {
  const n = Math.floor(pcm.length / 2);
  const step = Math.max(1, Math.round((rate * stepMs) / 1000));
  const rms: number[] = [];
  for (let start = 0; start < n; start += step) {
    const end = Math.min(n, start + step);
    let sum = 0;
    for (let i = start; i < end; i++) { const v = pcm.readInt16LE(i * 2) / 32768; sum += v * v; }
    rms.push(Math.sqrt(sum / (end - start)));
  }
  // The 95th percentile, so a single loud plosive does not shrink everything else.
  const sorted = [...rms].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
  if (p95 < FLOOR) return rms.map(() => 0);
  return rms.map((v) => Math.round(Math.min(1, v / p95) * 100) / 100);
}

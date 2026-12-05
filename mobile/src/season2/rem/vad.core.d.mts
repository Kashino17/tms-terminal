export interface Vad {
  feed(db: number, t: number): 'speech-start' | 'speech-end' | null;
  readonly speaking: boolean;
  reset(): void;
}
export function createVad(opts?: { startDb?: number; endSilenceMs?: number; minSpeechMs?: number }): Vad;

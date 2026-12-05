export interface Vad {
  feed(db: number, t: number): 'speech-start' | 'speech-end' | null;
  readonly speaking: boolean;
  stats(): { floor: number | null; speech: number | null };
  reset(): void;
}
export function createVad(opts?: { startMargin?: number; endSilenceMs?: number; minSpeechMs?: number; minStartDb?: number }): Vad;
export function micWanted(s: { open: boolean; muted: boolean; playing: boolean; server: string; connected: boolean; minimized?: boolean }): boolean;

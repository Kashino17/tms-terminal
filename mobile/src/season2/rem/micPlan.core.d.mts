export type MicPlan = 'off' | 'free' | 'ptt';
export function micPlan(s: {
  open: boolean; minimized: boolean; muted: boolean; playing: boolean;
  server: string; connected: boolean; holding: boolean;
}): MicPlan;

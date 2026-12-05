/**
 * How the phone's microphone runs for Rem (servers with the "rem-listen" ears):
 * - 'ptt':  held to talk — anywhere (room, bubble), even over her voice.
 * - 'free': the room listens hands-free; the Mac decides where an utterance ends.
 *           Never outside the room, never while she thinks or speaks (her own
 *           voice would become an utterance — no echo cancelling yet).
 * - 'off'
 */
export function micPlan({ open, minimized, muted, playing, server, connected, holding }) {
  if (!connected) return 'off';
  if (holding) return 'ptt';
  if (!open || minimized || muted || playing) return 'off';
  return server === 'listen' || server === 'sleep' ? 'free' : 'off';
}

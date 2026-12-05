/**
 * How the phone's microphone runs for Rem (servers with the "rem-listen" ears):
 * - 'ptt':  held to talk — anywhere (room, bubble), even over her voice.
 * - 'free': the room listens hands-free; the Mac decides where an utterance ends.
 *           Never outside the room, never while she thinks. While she speaks only
 *           with the echo-cancelling recorder (`aec`): the Mac then tells her echo
 *           from him and lets him interrupt — once its echo gate is armed.
 * - 'off'
 */
export function micPlan({ open, minimized, muted, playing, server, connected, holding, aec = false }) {
  if (!connected) return 'off';
  if (holding) return 'ptt';
  if (!open || minimized || muted) return 'off';
  if (playing || server === 'speak') return aec && server !== 'think' ? 'free' : 'off';
  return server === 'listen' || server === 'sleep' ? 'free' : 'off';
}

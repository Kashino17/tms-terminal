/**
 * How the phone's microphone runs for Rem (servers with the "rem-listen" ears):
 * - 'ptt':  held to talk — anywhere (room, bubble), even over her voice.
 * - 'free': the room listens hands-free; the Mac decides where an utterance ends.
 *           Never outside the room; on while she thinks (more words join his sentence). While she speaks only
 *           with the echo-cancelling recorder (`aec`): the Mac then tells her echo
 *           from him and lets him interrupt — once its echo gate is armed.
 * - 'off'
 */
export function micPlan({ open, minimized, muted, playing, server, connected, holding, aec = false }) {
  if (!connected) return 'off';
  if (holding) return 'ptt';
  if (!open || minimized || muted) return 'off';
  if (playing || server === 'speak') return aec ? 'free' : 'off';
  // Thinking: the ear stays open — he often goes on after a pause, and the Mac joins
  // those words to his sentence (it was closed here and they were lost: 337× on 05.12.).
  return server === 'listen' || server === 'sleep' || server === 'think' ? 'free' : 'off';
}

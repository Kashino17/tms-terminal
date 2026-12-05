package com.tms.terminal.rem

/** One spoken piece of Rem's answer (rem:speech). `audio` is base64 mp3, empty = nothing to hear. */
data class RemPiece(val turn: Int, val seq: Int, val text: String, val audio: String, val last: Boolean)

/** A prepared sound (MediaPlayer in the app, a fake in tests). */
interface RemSound {
    fun play(onEnd: () -> Unit)
    fun release()
}

/**
 * Plays Rem's pieces strictly in seq order as they arrive (same rules as the
 * app's speech/queue.core.mjs). Each piece is prepared the moment it arrives,
 * so the next one starts without a gap. A newer turn replaces the current one;
 * pieces of older turns are dropped. Single-threaded: call from the main looper.
 */
class RemSpeechQueue(
    private val load: (RemPiece) -> RemSound?,
    private val onPlayed: (RemPiece) -> Unit,
    private val onIdle: () -> Unit,
) {
    private var turn = -1
    private val pieces = HashMap<Int, RemPiece>()
    private val sounds = HashMap<Int, RemSound?>()
    private var next = 0
    private var current: RemSound? = null
    private var playing = false
    private var stopped = true

    /** Something is queued or playing. */
    val busy: Boolean get() = !stopped

    fun push(p: RemPiece) {
        if (p.turn < turn) return
        if (p.turn > turn) { drop(); turn = p.turn; next = 0; stopped = false }
        if (stopped || p.seq < next || pieces.containsKey(p.seq)) return
        pieces[p.seq] = p
        sounds[p.seq] = if (p.audio.isNotEmpty()) runCatching { load(p) }.getOrNull() else null
        pump()
    }

    /** Silence now; the rest of this turn is dropped (later pieces of it too). */
    fun stop() { drop() }

    private fun drop() {
        stopped = true; playing = false
        current?.release(); current = null
        sounds.values.forEach { it?.release() }
        sounds.clear(); pieces.clear()
    }

    private fun pump() {
        if (playing || stopped) return
        val p = pieces[next] ?: return   // not here yet
        val sound = sounds[next]
        playing = true
        val seq = next
        val myTurn = turn
        val ended = ended@{
            if (stopped || turn != myTurn || current !== sound) return@ended
            sound?.release(); current = null
            pieces.remove(seq); sounds.remove(seq)
            playing = false
            next = seq + 1
            if (p.last) { stopped = true; onIdle() } else pump()
        }
        onPlayed(p)
        if (sound == null) { ended(); return }
        current = sound
        sound.play(ended)
    }
}

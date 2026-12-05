package com.tms.terminal.rem

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.io.File

/**
 * Rem's voice in the bubble process: each rem:speech piece (base64 mp3) becomes a
 * temp file and a prepared MediaPlayer, so the next piece starts without a gap.
 */
class RemPlayer(private val ctx: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    /** For RemSpeechQueue.load: null when the piece cannot be played (it is then skipped). */
    fun load(p: RemPiece): RemSound? {
        val file = File(ctx.cacheDir, "rem-${p.turn}-${p.seq}-${System.nanoTime()}.mp3")
        return try {
            file.writeBytes(Base64.decode(p.audio, Base64.DEFAULT))
            val mp = MediaPlayer()
            mp.setAudioAttributes(attrs)
            mp.setDataSource(file.absolutePath)
            mp.prepare()
            Sound(mp, file)
        } catch (_: Exception) {
            file.delete()
            null
        }
    }

    private inner class Sound(private val mp: MediaPlayer, private val file: File) : RemSound {
        private var released = false
        override fun play(onEnd: () -> Unit) {
            if (released) return
            var ended = false
            val end = { if (!ended) { ended = true; main.post(onEnd) } }
            mp.setOnCompletionListener { end() }
            mp.setOnErrorListener { _, _, _ -> end(); true }
            try { mp.start() } catch (_: Exception) { end() }
        }

        override fun release() {
            if (released) return
            released = true
            try { mp.setOnCompletionListener(null); mp.release() } catch (_: Exception) {}
            file.delete()
        }
    }
}

package com.tms.terminal.rem

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream

/**
 * Rem's room microphone with echo cancellation (spec phase 5): the phone's
 * voice-call input (VOICE_COMMUNICATION + AcousticEchoCanceler) so the mic can
 * stay open while Rem speaks and he can talk over her. Writes the same growing
 * AAC-ADTS 16 kHz mono file as the expo-av recorder — the upload reads it while
 * it grows. Levels go to JS as "RemMicLevel" {db} about every 100 ms.
 * Whether the echo is really gone is measured on the Mac (echo gate), not assumed.
 */
class RemMicModule(ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    override fun getName() = "RemMic"

    override fun getConstants(): Map<String, Any> = mapOf("echoCancel" to AcousticEchoCanceler.isAvailable())

    /** One recording: its own stop flag, so a late old thread never records on (review #8). */
    private class Run { @Volatile var stop = false; var thread: Thread? = null }
    private var current: Run? = null

    private fun emit(event: String, fill: (com.facebook.react.bridge.WritableMap) -> Unit) {
        try {
            val map = Arguments.createMap()
            fill(map)
            reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, map)
        } catch (_: Throwable) { /* JS side gone */ }
    }

    @ReactMethod fun addListener(eventName: String) {}
    @ReactMethod fun removeListeners(count: Int) {}

    /** Starts recording into a fresh cache file; resolves {uri, aec} once the first bytes can follow. */
    @SuppressLint("MissingPermission")   // JS asks for RECORD_AUDIO before (expo-av permission)
    @ReactMethod
    fun start(promise: Promise) {
        stopNow()
        try {
            val file = File(reactApplicationContext.cacheDir, "rem-mic-${System.currentTimeMillis()}.aac")
            val minBuf = AudioRecord.getMinBufferSize(RemAdts.RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val rec = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RemAdts.RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, RemAdts.RATE / 5 * 2))
            if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); promise.reject("rem_mic", "Mikrofon nicht verfügbar"); return }
            val aec = if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(rec.audioSessionId)?.also { it.enabled = true } else null
            val ns = if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(rec.audioSessionId)?.also { it.enabled = true } else null
            val fmt = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RemAdts.RATE, 1).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, 48_000)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 4096)
            }
            val enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
            enc.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            enc.start()
            rec.startRecording()
            val out = FileOutputStream(file)
            val run = Run()
            run.thread = Thread({ loop(run, rec, enc, out, aec, ns) }, "rem-mic").also { it.start() }
            current = run
            val res = Arguments.createMap()
            res.putString("uri", "file://${file.absolutePath}")
            res.putBoolean("aec", aec?.enabled == true)
            promise.resolve(res)
        } catch (e: Throwable) {
            promise.reject("rem_mic", e.message ?: "Aufnahme fehlgeschlagen", e)
        }
    }

    @ReactMethod
    fun stop(promise: Promise) { stopNow(); promise.resolve(null) }

    private fun stopNow() {
        val run = current ?: return
        current = null
        run.stop = true
        try { run.thread?.join(1500) } catch (_: InterruptedException) {}
    }

    private fun loop(run: Run, rec: AudioRecord, enc: MediaCodec, out: FileOutputStream, aec: AcousticEchoCanceler?, ns: NoiseSuppressor?) {
        val pcm = ShortArray(1600)   // 100 ms
        val bytes = ByteArray(pcm.size * 2)
        val info = MediaCodec.BufferInfo()
        var pts = 0L
        var frame = ByteArray(0)
        fun drain(end: Boolean) {
            // At the end: until end-of-stream (the last words of a held sentence), at most 500 ms.
            val deadline = System.nanoTime() + 500_000_000L
            while (true) {
                val i = enc.dequeueOutputBuffer(info, if (end) 10_000 else 0)
                if (i < 0) { if (!end || System.nanoTime() > deadline) return else continue }
                val buf = enc.getOutputBuffer(i)
                if (buf != null && info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                    if (frame.size < info.size) frame = ByteArray(info.size)
                    buf.position(info.offset); buf.get(frame, 0, info.size)
                    out.write(RemAdts.header(info.size)); out.write(frame, 0, info.size)
                }
                enc.releaseOutputBuffer(i, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
            }
        }
        try {
            while (!run.stop) {
                val n = rec.read(pcm, 0, pcm.size)
                if (n == 0) continue
                if (n < 0) {
                    // Dead input (route change, audioserver restart): no busy loop — JS restarts us (review #5).
                    Log.w("RemMic", "read failed: $n")
                    if (!run.stop) emit("RemMicError") { it.putInt("code", n) }
                    break
                }
                val db = RemAdts.dbfs(pcm, n)
                emit("RemMicLevel") { it.putDouble("db", db) }
                for (k in 0 until n) { bytes[2 * k] = (pcm[k].toInt() and 0xFF).toByte(); bytes[2 * k + 1] = (pcm[k].toInt() shr 8).toByte() }
                var off = 0
                while (off < n * 2) {
                    val ii = enc.dequeueInputBuffer(10_000)
                    if (ii < 0) { drain(false); continue }
                    val ib = enc.getInputBuffer(ii) ?: break
                    ib.clear()
                    val len = minOf(ib.remaining(), n * 2 - off)
                    ib.put(bytes, off, len)
                    enc.queueInputBuffer(ii, 0, len, pts, 0)
                    pts += len / 2 * 1_000_000L / RemAdts.RATE
                    off += len
                    drain(false)
                }
                out.flush()
            }
            val ii = enc.dequeueInputBuffer(10_000)
            if (ii >= 0) enc.queueInputBuffer(ii, 0, 0, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            drain(true)
        } catch (e: Throwable) {
            Log.w("RemMic", "recording stopped: ${e.message}")
        } finally {
            try { rec.stop() } catch (_: Throwable) {}
            rec.release()
            aec?.release(); ns?.release()
            try { enc.stop() } catch (_: Throwable) {}
            enc.release()
            try { out.flush(); out.close() } catch (_: Throwable) {}
        }
    }

    override fun invalidate() { stopNow(); super.invalidate() }
}

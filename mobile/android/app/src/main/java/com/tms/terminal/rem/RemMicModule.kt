package com.tms.terminal.rem

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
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

    // ── Her voice on the call path ─────────────────────────────────────────
    // Field 05.12.: the recorder said "aec on", yet the Mac heard her in 60 of 60 probes. Her
    // voice played as media (expo-av), and Samsung's echo canceller only subtracts what plays
    // on the voice-call path. In call mode her pieces play as a call — on the loudspeaker.
    private val voiceAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    // Outside call mode (room minimized, headphones) her voice is ordinary speech audio.
    private val mediaAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    /** A piece: its file, and a player prepared for the path (call or media) it was prepared on. */
    private class Piece(val path: String) { var mp: MediaPlayer? = null; var call = false }
    private val players = HashMap<Int, Piece>()
    private var nextVoice = 1
    private var callOn = false
    /** Her loudness: 1 normally, lower while someone talks over her (rem:duck). */
    private var volume = 1f

    private fun audio() = reactApplicationContext.getSystemService(AudioManager::class.java)

    /** Headphones: no echo to cancel — her voice stays media (better sound, no call mode). */
    private fun headphones(am: AudioManager): Boolean = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET || (Build.VERSION.SDK_INT >= 31 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET)
    }

    /** Resolves whether call mode is on now (false with headphones or on failure). */
    @ReactMethod
    fun callMode(on: Boolean, promise: Promise) {
        val am = audio()
        try {
            if (on && !callOn && !headphones(am)) {
                am.mode = AudioManager.MODE_IN_COMMUNICATION
                // Call mode routes to the earpiece by default: the room talks over the loudspeaker.
                if (Build.VERSION.SDK_INT >= 31) {
                    am.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }?.let { am.setCommunicationDevice(it) }
                } else {
                    @Suppress("DEPRECATION")
                    am.isSpeakerphoneOn = true
                }
                callOn = true
            } else if (!on && callOn) {
                if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice() else speakerOff(am)
                am.mode = AudioManager.MODE_NORMAL
                callOn = false
            }
            promise.resolve(callOn)
        } catch (e: Throwable) {
            Log.w("RemMic", "call mode: ${e.message}")
            promise.resolve(false)
        }
    }

    @Suppress("DEPRECATION")
    private fun speakerOff(am: AudioManager) { am.isSpeakerphoneOn = false }

    /**
     * The path is chosen for the moment it plays (06.12.: a piece prepared as a call kept
     * playing after call mode ended — Android then routes it to the earpiece: dull and quiet).
     */
    private fun prepare(p: Piece): MediaPlayer {
        p.mp?.let { if (p.call == callOn) return it; try { it.release() } catch (_: Throwable) {} }
        val mp = MediaPlayer()
        try {
            mp.setAudioAttributes(if (callOn) voiceAttrs else mediaAttrs)
            mp.setDataSource(p.path)
            mp.prepare()
        } catch (e: Throwable) { mp.release(); p.mp = null; throw e }
        p.mp = mp
        p.call = callOn
        try { mp.setVolume(volume, volume) } catch (_: Throwable) {}
        return mp
    }

    /** All of her voice quieter or back to full — also pieces already playing (talked over: rem:duck). */
    @ReactMethod
    fun voiceVolume(v: Double) {
        volume = v.toFloat().coerceIn(0f, 1f)
        for (p in players.values) try { p.mp?.setVolume(volume, volume) } catch (_: Throwable) {}
    }

    /** One piece of her voice, prepared for the current path; resolves an id for voicePlay/voiceRelease. */
    @ReactMethod
    fun voiceLoad(uri: String, promise: Promise) {
        val p = Piece(uri.removePrefix("file://"))
        try {
            prepare(p)
            val id = nextVoice++
            players[id] = p
            promise.resolve(id)
        } catch (e: Throwable) {
            promise.reject("rem_voice", e.message ?: "Stimme nicht abspielbar", e)
        }
    }

    /** Plays a loaded piece; "RemVoiceEnd" {id} when it is over (also on an error). */
    @ReactMethod
    fun voicePlay(id: Int) {
        val end = { emit("RemVoiceEnd") { it.putInt("id", id) } }
        val p = players[id] ?: return end()
        val mp = try { prepare(p) } catch (_: Throwable) { return end() }
        mp.setOnCompletionListener { end() }
        mp.setOnErrorListener { _, _, _ -> end(); true }
        // A clip plays again and again: from the start each time.
        try { mp.setVolume(volume, volume); mp.seekTo(0); mp.start() } catch (_: Throwable) { end() }
    }

    @ReactMethod
    fun voiceRelease(id: Int) {
        val mp = players.remove(id)?.mp ?: return
        try { mp.setOnCompletionListener(null); mp.release() } catch (_: Throwable) {}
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

    override fun invalidate() {
        stopNow()
        for (id in players.keys.toList()) voiceRelease(id)
        // The app going away must never leave the phone in call mode (all audio would sound like a call).
        if (callOn) try {
            val am = audio()
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice() else speakerOff(am)
            am.mode = AudioManager.MODE_NORMAL
            callOn = false
        } catch (_: Throwable) {}
        super.invalidate()
    }
}

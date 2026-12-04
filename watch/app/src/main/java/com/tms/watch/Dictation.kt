package com.tms.watch

import android.content.Context
import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.RandomAccessFile
import java.util.concurrent.TimeUnit

/**
 * Dictation through the Mac's Whisper — the same streamed protocol as the
 * phone's bubble (server/src/audio/dictation.ts, `?role=dictation`).
 * The AAC file grows while you speak and is uploaded as it grows, so the
 * server has most of it transcribed by the time you let go.
 */
object Dictation {
    enum class Phase { IDLE, RECORDING, WAITING }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _phase = MutableStateFlow(Phase.IDLE)
    val phase: StateFlow<Phase> = _phase
    /** Mic level 0..1 for the wave. */
    private val _level = MutableStateFlow(0f)
    val level: StateFlow<Float> = _level

    private var recorder: WatchRecorder? = null
    private var upload: DictationUploadK? = null
    private var ws: Link? = null
    @Volatile private var open = false
    private var pumpJob: Job? = null
    private var onText: ((String) -> Unit)? = null

    fun start(ctx: Context): Boolean {
        if (_phase.value != Phase.IDLE) return false
        val rec = WatchRecorder(ctx.applicationContext)
        val file = try { rec.start() } catch (e: Exception) { Conn.toastLater("Mikro nicht verfügbar"); return false }
        recorder = rec
        val io = object : UploadIO {
            override fun send(json: String) = open && (ws?.send(json) ?: false)
            override fun fileSize() = file.length()
            override fun read(pos: Long, len: Int): ByteArray = RandomAccessFile(file, "r").use { f ->
                f.seek(pos); val b = ByteArray(len); val n = f.read(b); if (n <= 0) ByteArray(0) else b.copyOf(n)
            }
            override fun now() = System.currentTimeMillis()
        }
        upload = DictationUploadK("w${System.currentTimeMillis()}", "adts", false, io) { Base64.encodeToString(it, Base64.NO_WRAP) }
        _phase.value = Phase.RECORDING
        connect()
        pumpJob = scope.launch {
            while (isActive && _phase.value == Phase.RECORDING) {
                _level.value = (recorder?.level() ?: 0) / 32767f
                upload?.pump()
                delay(200)
            }
        }
        return true
    }

    /** Stop and transcribe; [then] gets the text on the main thread. */
    fun finish(then: (String) -> Unit) {
        val rec = recorder ?: return
        val up = upload ?: return
        recorder = null
        _level.value = 0f
        if (!rec.stop()) { cleanup(); Conn.toastLater("Nichts gehört"); return }
        onText = then
        _phase.value = Phase.WAITING
        pumpJob?.cancel()
        scope.launch {
            up.finish()
            // Server silent for long → give up rather than spin forever.
            val t0 = System.currentTimeMillis()
            while (_phase.value == Phase.WAITING && System.currentTimeMillis() - t0 < 45_000) delay(300)
            if (_phase.value == Phase.WAITING) { cleanup(); Conn.toastLater("Transkription dauert zu lange") }
        }
    }

    fun cancel() {
        upload?.let { u -> ws?.send(JSONObject().put("type", "dictation:cancel").put("payload", JSONObject().put("id", u.id)).toString()) }
        recorder?.discard(); recorder = null
        cleanup()
    }

    private fun cleanup() {
        pumpJob?.cancel(); pumpJob = null
        upload = null; onText = null
        _level.value = 0f
        _phase.value = Phase.IDLE
        ws?.close(); ws = null; open = false
    }

    private fun connect() {
        ws = Links.open("dictation", Links.preferred, object : LinkListener {
            override fun onOpen(link: Link) {
                if (link !== ws) return
                open = true
                scope.launch { upload?.onConnected() }
            }

            override fun onMessage(link: Link, text: String) {
                val up = upload ?: return
                val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (up.onServer(msg)) {
                    Outcome.RESULT -> {
                        val t = up.text.orEmpty().trim()
                        val cb = onText
                        cleanup()
                        if (t.isEmpty()) Conn.toastLater("Nichts verstanden")
                        else if (cb != null) scope.launch { withContext(Dispatchers.Main) { cb(t) } }
                    }
                    Outcome.ERROR -> { val e = up.error; cleanup(); Conn.toastLater(e ?: "Transkription fehlgeschlagen") }
                    Outcome.RESTART -> scope.launch { up.pump(); if (up.isEnded) up.finish() }
                    null -> Unit
                }
            }

            override fun onDown(link: Link, everOpen: Boolean) {
                if (link !== ws) return
                open = false; ws = null
                // The other way next time if this one never came up.
                if (!everOpen) Links.preferred = if (link.viaPhone) Route.DIRECT else Route.PHONE
                if (_phase.value != Phase.IDLE) scope.launch { delay(1000); if (_phase.value != Phase.IDLE && ws == null) connect() }
            }
        })
    }
}

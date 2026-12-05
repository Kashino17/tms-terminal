package com.tms.terminal.rem

import android.Manifest
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import com.tms.terminal.bubble.BubbleConfig
import com.tms.terminal.bubble.BubbleRecorder
import com.tms.terminal.bubble.DictationUploadK
import com.tms.terminal.bubble.Outcome
import com.tms.terminal.bubble.UploadIO
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile

/**
 * "Rem überall": Rem's bubble outside TMS, living in the dictation bubble's process
 * (it has the background microphone). Holding her circle streams a `rem-` upload with
 * mode 'ptt' over her own socket; the Mac's ears turn it into her turn. Her answer
 * plays here piece by piece, the words show in the speech bubble. Main-looper only,
 * except the upload's pump/finish (worker).
 */
class RemEverywhere(
    private val ctx: Context,
    private val config: BubbleConfig,
    private val worker: Handler,
    /** The dictation bubble is recording: it keeps the microphone. */
    private val dictationRecording: () -> Boolean,
    private val log: (String) -> Unit,
) : RemOverlay.Callbacks {

    companion object {
        private const val TAG = "TmsRem"
        private const val PUMP_MS = 400L
        private const val LEVEL_MS = 100L
        /** A hold's upload that never gets its result is dropped after this. */
        private const val UPLOAD_GIVE_UP_MS = 60_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private val overlay = RemOverlay(ctx, config, this, log)
    private val recorder = BubbleRecorder(ctx)
    private val player = RemPlayer(ctx)
    private val socket = RemSocket(config, onConnected = ::onConnected, onMessage = ::onServer)
    private val queue = RemSpeechQueue(
        load = { player.load(it) },
        onPlayed = ::onPlayed,
        onIdle = { overlay.setLevel(0f); overlay.say(done = true); evaluate() },
    )

    /** The app in front, from window events (RemRules.frontPackage). */
    private var front: String? = null
    private var holding = false
    @Volatile private var upload: DictationUploadK? = null
    private var uploadFile: File? = null
    private var awaitingConfirm = false
    private var openedAnnounce: Boolean? = null
    private var destroyed = false
    private var envelope: FloatArray = FloatArray(0)
    private var pieceMs = 0
    private var pieceStart = 0L

    /** Rem holds the microphone (the dictation bubble must not start). */
    val holdingMic: Boolean get() = holding

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) { main.post { evaluate() } }
    }

    init {
        androidx.core.content.ContextCompat.registerReceiver(ctx, screenReceiver, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF); addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_USER_PRESENT)
        }, androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    // ── visibility ──────────────────────────────────────────────────────
    fun onWindowEvent(pkg: String?, cls: String?) {
        val next = RemRules.frontPackage(front, pkg, cls, ctx.packageName)
        if (next != front) { front = next; evaluate() }
    }

    /** The app windows on screen right now (the service reads the window list). */
    fun onWindows(apps: List<RemRules.AppWindow>) {
        val next = RemRules.frontFromWindows(apps, front, ctx.packageName)
        if (next != front) { front = next; evaluate() }
    }

    private val busy: Boolean get() = holding || upload != null || queue.busy || awaitingConfirm

    fun evaluate() {
        if (destroyed) return
        val now = System.currentTimeMillis()
        val screenOn = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive
        val locked = (ctx.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked
        // Locked or dark: she stops whatever she does — no voice, no mic, no socket.
        if ((locked || !screenOn) && busy) { queue.stop(); dropUpload(); awaitingConfirm = false; overlay.setLevel(0f) }
        val show = screenOn && RemRules.visible(
            enabled = config.remEverywhere, configured = config.isConfigured,
            appForeground = RemRules.isTms(front, ctx.packageName),
            snoozedUntil = config.remSnoozedUntil, now = now, busy = busy, locked = locked)
        if (show) {
            overlay.show()
            socket.ensure()
            // "Meldungen vorlesen" changed while open: open again with the new setting.
            if (socket.isOpen && openedAnnounce != null && openedAnnounce != config.remAnnounce) openRem()
        } else if (overlay.visible || socket.isOpen) {
            overlay.hide()
            socket.send("rem:close")
            socket.close()
            openedAnnounce = null
        }
        val wakeIn = config.remSnoozedUntil - now
        if (wakeIn > 0) { main.removeCallbacks(reevaluate); main.postDelayed(reevaluate, wakeIn + 200) }
    }

    private val reevaluate = Runnable { evaluate() }

    fun onScreenChanged() = overlay.onScreenChanged()

    fun destroy() {
        destroyed = true
        try { ctx.unregisterReceiver(screenReceiver) } catch (_: Exception) {}
        main.removeCallbacksAndMessages(null)
        queue.stop()
        recorder.discard()
        socket.send("rem:close")
        socket.close()
        overlay.destroy()
    }

    // ── socket ──────────────────────────────────────────────────────────
    private fun onConnected() {
        openRem()
        upload?.let { u -> worker.post { try { u.onConnected() } catch (_: Exception) {} } }
    }

    private fun openRem() {
        val announce = config.remAnnounce
        openedAnnounce = announce
        socket.send("rem:open", JSONObject().put("greet", false).put("background", true).put("announce", announce))
    }

    private fun onServer(msg: JSONObject) {
        val type = msg.optString("type")
        val p = msg.optJSONObject("payload") ?: JSONObject()
        if (type.startsWith("dictation:")) { onUploadMessage(msg, p); return }
        when (type) {
            "rem:speech_started" -> overlay.say(you = "…")
            "rem:partial" -> {
                val text = p.optString("text", "")
                when {
                    !p.optBoolean("final") -> overlay.say(you = text.ifEmpty { "…" })
                    text.isNotEmpty() -> overlay.say(you = text, youFinal = true)
                    else -> overlay.note("Nichts verstanden – halt mich gedrückt, solange du sprichst.")
                }
            }
            "rem:speech" -> {
                val piece = RemPiece(p.optInt("turn"), p.optInt("seq"), p.optString("text", ""), p.optString("audio", ""), p.optBoolean("last"))
                if (piece.audio.isEmpty() && !piece.last && piece.text.isEmpty()) return
                envelopes[piece.seq] = p.optJSONArray("envelope") to p.optInt("ms")
                queue.push(piece)
                evaluate()
            }
            "rem:text" -> overlay.say(rem = p.optString("text"), done = true)
            // She shows something (field 05.12.: "ich zeig's dir" — and outside TMS nothing came):
            // a terminal or the overview opens in TMS itself.
            "rem:panel" -> when (p.optString("kind")) {
                "terminal" -> p.optString("terminal").takeIf { it.isNotEmpty() }?.let { openTms("com.tms.terminal://terminal?id=${Uri.encode(it)}") }
                "overview" -> openTms("com.tms.terminal://terminals")
                else -> {}
            }
            "rem:confirm" -> {
                val id = p.optString("id")
                val target = p.optJSONObject("target")
                awaitingConfirm = true
                // Her own wording comes with more time to read it (secs from the Mac); his words: 3 s.
                overlay.confirm(target?.optString("name") ?: "Terminal", p.optString("text"), p.optInt("secs", 3).coerceIn(2, 15)) { ok ->
                    awaitingConfirm = false
                    socket.send("rem:confirm", JSONObject().put("id", id).put("ok", ok))
                    evaluate()
                }
            }
            else -> {}
        }
    }

    // ── her voice ───────────────────────────────────────────────────────
    private val envelopes = HashMap<Int, Pair<JSONArray?, Int>>()

    private fun onPlayed(p: RemPiece) {
        socket.send("rem:played", JSONObject().put("seq", p.seq))
        if (p.text.isNotEmpty()) overlay.say(rem = p.text)
        val (env, ms) = envelopes.remove(p.seq) ?: (null to 0)
        envelope = FloatArray(env?.length() ?: 0) { env!!.optDouble(it, 0.0).toFloat() }
        pieceMs = ms; pieceStart = System.currentTimeMillis()
        main.removeCallbacks(voiceTick); main.post(voiceTick)
    }

    /** The ring follows her loudness (the server's envelope of the piece). */
    private val voiceTick = object : Runnable {
        override fun run() {
            if (holding || !queue.busy || envelope.isEmpty() || pieceMs <= 0) { if (!holding) overlay.setLevel(0f); return }
            val t = (System.currentTimeMillis() - pieceStart).toFloat() / pieceMs
            if (t >= 1f) { overlay.setLevel(0f); return }
            overlay.setLevel(envelope[(t * envelope.size).toInt().coerceIn(0, envelope.size - 1)])
            main.postDelayed(this, 60)
        }
    }

    // ── hold to talk ────────────────────────────────────────────────────
    override fun onHold(down: Boolean) {
        if (down) startHold() else endHold()
    }

    private fun startHold() {
        if (holding) return
        if (!RemRules.mayHold(dictationRecording())) { overlay.note("Das Diktat nimmt gerade auf."); return }
        if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            overlay.note("Mikrofon-Berechtigung fehlt — TMS öffnen"); return
        }
        if (!socket.isOpen) { overlay.note("Der Mac ist gerade nicht verbunden."); socket.ensure(); return }
        // Talking over her: she stops.
        if (queue.busy) { queue.stop(); socket.send("rem:stop") }
        dropUpload()
        val file = try { recorder.start() } catch (e: Exception) {
            Log.w(TAG, "recorder start failed", e)
            overlay.note("Aufnahme konnte nicht gestartet werden"); return
        }
        val id = "rem-" + java.lang.Long.toString(System.currentTimeMillis(), 36) + java.lang.Long.toString((Math.random() * 1e9).toLong(), 36)
        val u = DictationUploadK(id, "adts", false, fileIO(file), mapOf("mode" to "ptt")) { Base64.encodeToString(it, Base64.NO_WRAP) }
        upload = u; uploadFile = file
        holding = true
        overlay.setHolding(true)
        overlay.say(you = "…")
        worker.post { try { u.begin() } catch (_: Exception) {} }
        worker.postDelayed(pumpTick, PUMP_MS)
        main.post(levelTick)
    }

    private fun endHold() {
        if (!holding) return
        holding = false
        overlay.setHolding(false); overlay.setLevel(0f)
        main.removeCallbacks(levelTick)
        worker.removeCallbacks(pumpTick)
        val u = upload ?: return
        if (!recorder.stop()) {
            // Android had no audio at all: too short.
            socket.send("dictation:cancel", JSONObject().put("id", u.id))
            dropUpload()
            overlay.note("Zu kurz – halt mich gedrückt, solange du sprichst.")
            evaluate()
            return
        }
        socket.send("rem:ptt_end", JSONObject().put("id", u.id))
        worker.post { try { if (upload === u) u.finish() } catch (_: Exception) {} }
        main.postDelayed(giveUp, UPLOAD_GIVE_UP_MS)
    }

    private val giveUp = Runnable { if (upload != null && !holding) { dropUpload(); evaluate() } }

    private val pumpTick = object : Runnable {
        override fun run() {
            val u = upload ?: return
            if (!holding) return
            try { u.pump() } catch (e: Exception) { Log.w(TAG, "pump", e) }
            worker.postDelayed(this, PUMP_MS)
        }
    }

    private val levelTick = object : Runnable {
        override fun run() {
            if (!holding) return
            overlay.setLevel((recorder.level() / 12000f).coerceAtMost(1f))
            main.postDelayed(this, LEVEL_MS)
        }
    }

    private fun onUploadMessage(msg: JSONObject, p: JSONObject) {
        val u = upload ?: return
        if (p.optString("id") != u.id) return
        when (u.onServer(msg)) {
            // The words came as rem:partial; the result only closes the upload.
            Outcome.RESULT, Outcome.ERROR -> { dropUpload(); evaluate() }
            Outcome.RESTART -> if (u.isEnded) worker.post { try { u.finish() } catch (_: Exception) {} }
            null -> {}
        }
    }

    private fun dropUpload() {
        main.removeCallbacks(giveUp)
        upload = null
        if (holding) { holding = false; overlay.setHolding(false) }
        recorder.discard()
        uploadFile?.delete(); uploadFile = null
    }

    // ── circle ──────────────────────────────────────────────────────────
    override fun onTap() = openTms("com.tms.terminal://rem")   // TMS with the room open

    private fun openTms(link: String) {
        val i = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(ctx.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        try { ctx.startActivity(i) } catch (e: Exception) {
            ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.let { it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); ctx.startActivity(it) }
        }
    }

    override fun onSnooze() {
        if (queue.busy) { queue.stop(); socket.send("rem:stop") }
        config.remSnoozedUntil = RemRules.snoozeUntil(System.currentTimeMillis())
        log("Rem schläft 15 Minuten")
        evaluate()
    }

    private fun fileIO(file: File) = object : UploadIO {
        override fun send(json: String) = socket.sendRaw(json)
        override fun fileSize() = file.length()
        override fun read(pos: Long, len: Int): ByteArray = if (!file.exists()) ByteArray(0) else RandomAccessFile(file, "r").use { raf ->
            val buf = ByteArray(len)
            raf.seek(pos)
            val n = raf.read(buf, 0, len)
            if (n <= 0) ByteArray(0) else if (n == len) buf else buf.copyOf(n)
        }
        override fun now() = System.currentTimeMillis()
    }
}

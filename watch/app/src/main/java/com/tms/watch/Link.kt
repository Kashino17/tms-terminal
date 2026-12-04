package com.tms.watch

import android.content.Context
import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** One text channel to the server — either a direct WebSocket or relayed by the phone. */
interface Link {
    val viaPhone: Boolean
    fun send(text: String): Boolean
    fun close()
}

interface LinkListener {
    fun onOpen(link: Link)
    fun onMessage(link: Link, text: String)
    /** Gone (or never came up). [everOpen] false = this way did not work. */
    fun onDown(link: Link, everOpen: Boolean)
}

enum class Route { DIRECT, PHONE }

/**
 * Picks the way to the server: home WLAN directly (fast), else over the phone
 * (Bluetooth → Fold → Tailscale → Mac). Remembers what worked last.
 */
object Links {
    private const val TAG = "Links"
    lateinit var app: Context
    @Volatile var url = ""
    @Volatile var token = ""

    val http: OkHttpClient = OkHttpClient.Builder()
        .pingInterval(15, TimeUnit.SECONDS)
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .build()

    /** Last route that came up — tried first next time. */
    @Volatile var preferred = Route.DIRECT

    fun open(role: String, route: Route, l: LinkListener): Link =
        if (route == Route.DIRECT) DirectLink(role, l) else PhoneLink(role, l)

    /* ── direct ── */
    private class DirectLink(role: String, private val l: LinkListener) : Link {
        override val viaPhone = false
        @Volatile private var up = false
        private val ws: WebSocket
        init {
            val sep = if (url.contains('?')) '&' else '?'
            ws = http.newWebSocket(Request.Builder().url("$url${sep}role=$role&token=$token").build(), object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) { up = true; preferred = Route.DIRECT; l.onOpen(this@DirectLink) }
                override fun onMessage(webSocket: WebSocket, text: String) = l.onMessage(this@DirectLink, text)
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = l.onDown(this@DirectLink, up)
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = l.onDown(this@DirectLink, up)
            })
        }
        override fun send(text: String) = ws.send(text)
        override fun close() { ws.close(1000, "bye") }
    }

    /* ── over the phone ── */
    private val channels = ConcurrentHashMap<String, PhoneLink>()
    @Volatile private var listening = false

    private val onPhone = MessageClient.OnMessageReceivedListener { e: MessageEvent ->
        val o = runCatching { JSONObject(String(e.data, Charsets.UTF_8)) }.getOrNull() ?: return@OnMessageReceivedListener
        val ch = channels[o.optString("c")] ?: return@OnMessageReceivedListener
        when (e.path) {
            "/tms/up" -> ch.up()
            "/tms/msg" -> ch.msg(o.optString("d"))
            "/tms/down" -> ch.down()
        }
    }

    private fun ensureListening() {
        if (listening) return
        listening = true
        Wearable.getMessageClient(app).addListener(onPhone)
    }

    /** Blocking — call off the main thread. */
    private fun phoneNode(): String? = runCatching {
        Tasks.await(Wearable.getNodeClient(app).connectedNodes, 3, TimeUnit.SECONDS)
            .sortedByDescending { it.isNearby }.firstOrNull()?.id
    }.getOrNull()

    private fun toPhone(node: String, path: String, o: JSONObject): Boolean = runCatching {
        Tasks.await(Wearable.getMessageClient(app).sendMessage(node, path, o.toString().toByteArray(Charsets.UTF_8)), 5, TimeUnit.SECONDS)
        true
    }.getOrElse { Log.w(TAG, "to phone $path failed: ${it.message}"); false }

    private class PhoneLink(private val role: String, private val l: LinkListener) : Link {
        override val viaPhone = true
        val c = UUID.randomUUID().toString().take(12)
        @Volatile private var node: String? = null
        @Volatile private var isUp = false
        @Volatile private var closed = false
        private val out = java.util.concurrent.Executors.newSingleThreadExecutor()

        init {
            ensureListening()
            channels[c] = this
            out.execute {
                val n = phoneNode()
                if (n == null || !toPhone(n, "/tms/open", JSONObject().put("c", c).put("role", role))) { down(); return@execute }
                node = n
            }
            // No answer within 12 s: the phone app is not there / has no server.
            Thread { Thread.sleep(12_000); if (!isUp && !closed) down() }.apply { isDaemon = true }.start()
        }

        fun up() { if (closed) return; isUp = true; preferred = Route.PHONE; l.onOpen(this) }
        fun msg(d: String) { if (!closed) l.onMessage(this, d) }
        fun down() {
            if (closed) return
            closed = true
            channels.remove(c)
            l.onDown(this, isUp)
            out.shutdown()
        }

        override fun send(text: String): Boolean {
            if (closed || !isUp) return false
            // Keep the order of frames: one sender thread.
            runCatching { out.execute { node?.let { toPhone(it, "/tms/send", JSONObject().put("c", c).put("d", text)) } } }
            return true
        }

        override fun close() {
            val n = node
            if (!closed && n != null) runCatching { Thread { toPhone(n, "/tms/close", JSONObject().put("c", c)) }.start() }
            closed = true
            channels.remove(c)
            out.shutdown()
        }
    }

    /**
     * Short-lived exchange for a notification button or the tile while the app
     * is not running: open, send [msgs], wait for the first reply of type
     * [waitFor] (if any), close. Returns that reply, "" if sent without waiting,
     * null if the server was not reachable. Blocking — call from a worker.
     */
    fun oneShot(msgs: List<String>, waitFor: String? = null, timeoutMs: Long = 15_000): String? {
        val lock = Object()
        fun attempt(route: Route): String? {
            var done = false
            var result: String? = null
            val link = open("watch", route, object : LinkListener {
                override fun onOpen(link: Link) {
                    msgs.forEach { link.send(it) }
                    if (waitFor == null) synchronized(lock) { result = ""; done = true; lock.notifyAll() }
                }
                override fun onMessage(link: Link, text: String) {
                    if (waitFor == null) return
                    val t = runCatching { JSONObject(text).optString("t") }.getOrNull()
                    if (t == waitFor) synchronized(lock) { result = text; done = true; lock.notifyAll() }
                }
                override fun onDown(link: Link, everOpen: Boolean) { synchronized(lock) { done = true; lock.notifyAll() } }
            })
            synchronized(lock) { val end = System.currentTimeMillis() + timeoutMs; while (!done && System.currentTimeMillis() < end) lock.wait(300) }
            // Let the last frames leave before closing (the phone relay sends in order).
            Thread { Thread.sleep(1500); link.close() }.start()
            return result
        }
        val first = preferred
        return attempt(first) ?: attempt(if (first == Route.DIRECT) Route.PHONE else Route.DIRECT)
    }
}

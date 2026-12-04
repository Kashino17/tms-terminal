package com.tms.terminal

import android.content.Context
import android.util.Log
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import com.tms.terminal.bubble.BubbleConfig
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Relay for the Galaxy Watch when it is away from the home WLAN.
 *
 * The watch (same package, same signing key → Wear Data Layer trusts it) asks
 * over Bluetooth for a channel; the phone opens the WebSocket to the TMS server
 * with ITS OWN server address and token (the ones the dictation bubble already
 * uses, so it works over Tailscale) and passes every text frame through.
 *
 *  watch → phone   /tms/open  {c, role}    open ws ?role=<watch|dictation>
 *                  /tms/send  {c, d}       one text frame
 *                  /tms/close {c}
 *  phone → watch   /tms/up    {c}          server accepted
 *                  /tms/msg   {c, d}       one text frame
 *                  /tms/down  {c}          channel gone (watch reopens)
 */
class WatchRelayService : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        val o = runCatching { JSONObject(String(event.data, Charsets.UTF_8)) }.getOrNull() ?: return
        val c = o.optString("c").takeIf { it.isNotBlank() && it.length < 40 } ?: return
        when (event.path) {
            "/tms/open" -> WatchRelay.open(applicationContext, event.sourceNodeId, c, o.optString("role", "watch"))
            "/tms/send" -> WatchRelay.send(c, o.optString("d"))
            "/tms/close" -> WatchRelay.close(c)
        }
    }
}

object WatchRelay {
    private const val TAG = "WatchRelay"
    private val http = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .build()
    private val channels = ConcurrentHashMap<String, WebSocket>()

    fun open(ctx: Context, node: String, c: String, role: String) {
        channels.remove(c)?.cancel()
        val cfg = BubbleConfig(ctx)
        if (!cfg.isConfigured || (role != "watch" && role != "dictation")) { reply(ctx, node, "/tms/down", c, null); return }
        val url = "ws://${cfg.host}:${cfg.port}/?token=${URLEncoder.encode(cfg.token, "UTF-8")}&role=$role"
        Log.i(TAG, "open $c ($role) → ${cfg.host}")
        val ws = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = reply(ctx, node, "/tms/up", c, null)
            override fun onMessage(webSocket: WebSocket, text: String) = reply(ctx, node, "/tms/msg", c, text)
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = gone(ctx, node, c, webSocket)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.w(TAG, "channel $c failed: ${t.message}")
                gone(ctx, node, c, webSocket)
            }
        })
        channels[c] = ws
    }

    fun send(c: String, d: String) { channels[c]?.send(d) }

    fun close(c: String) { channels.remove(c)?.close(1000, "watch") }

    private fun gone(ctx: Context, node: String, c: String, ws: WebSocket) {
        if (channels.remove(c, ws)) reply(ctx, node, "/tms/down", c, null)
    }

    private fun reply(ctx: Context, node: String, path: String, c: String, d: String?) {
        val o = JSONObject().put("c", c)
        if (d != null) o.put("d", d)
        Wearable.getMessageClient(ctx).sendMessage(node, path, o.toString().toByteArray(Charsets.UTF_8))
            .addOnFailureListener { Log.w(TAG, "to watch failed: ${it.message}") }
    }
}

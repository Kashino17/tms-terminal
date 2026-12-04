package com.tms.watch

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.wear.tiles.TileService
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONArray
import org.json.JSONObject

/**
 * Notifications built on the watch itself (the server sends data-only FCM):
 * "Terminal wartet" with the prompt's options as buttons, and "fertig".
 * A button sends the answer WITH the prompt's fingerprint — the server types
 * only if exactly that prompt is still open, same as in the app.
 */
object Push {
    const val CH_PROMPT = "prompt"
    const val CH_DONE = "done"

    fun channels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_PROMPT, "Wartet auf dich", NotificationManager.IMPORTANCE_HIGH).apply {
            enableVibration(true); vibrationPattern = longArrayOf(0, 120, 90, 120)
        })
        nm.createNotificationChannel(NotificationChannel(CH_DONE, "Fertig", NotificationManager.IMPORTANCE_DEFAULT))
    }

    fun notifId(id: String) = id.hashCode()

    fun openApp(ctx: Context, id: String): PendingIntent = PendingIntent.getActivity(
        ctx, notifId(id),
        Intent(ctx, MainActivity::class.java).putExtra("open", id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun canPost(ctx: Context) =
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun showPrompt(ctx: Context, d: Map<String, String>) {
        if (!canPost(ctx)) return
        val id = d["id"] ?: return
        val fp = d["fp"] ?: return
        val title = d["title"].orEmpty()
        val q = d["q"].orEmpty().ifBlank { "wartet auf deine Antwort" }
        val opts = runCatching { JSONArray(d["opts"] ?: "[]") }.getOrNull()
            ?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
            .ifEmpty { if (d["kind"] == "confirm") listOf("Ja", "Nein") else emptyList() }
        val b = NotificationCompat.Builder(ctx, CH_PROMPT)
            .setSmallIcon(R.drawable.ic_tms)
            .setContentTitle("$title wartet")
            .setContentText(q)
            .setStyle(NotificationCompat.BigTextStyle().bigText(q))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(openApp(ctx, id))
        opts.take(3).forEachIndexed { i, label ->
            val pi = PendingIntent.getBroadcast(
                ctx, notifId(id) * 8 + i,
                Intent(ctx, AnswerReceiver::class.java).putExtra("id", id).putExtra("fp", fp).putExtra("i", i).putExtra("label", label),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            b.addAction(0, label.take(40), pi)
        }
        NotificationManagerCompat.from(ctx).notify(notifId(id), b.build())
    }

    fun showDone(ctx: Context, d: Map<String, String>) {
        if (!canPost(ctx)) return
        val id = d["id"] ?: return
        val task = d["task"].orEmpty()
        val n = NotificationCompat.Builder(ctx, CH_DONE)
            .setSmallIcon(R.drawable.ic_tms)
            .setContentTitle("${d["title"].orEmpty()} fertig")
            .setContentText(task.ifBlank { "Die KI ist fertig" })
            .setAutoCancel(true)
            .setContentIntent(openApp(ctx, id))
            .build()
        NotificationManagerCompat.from(ctx).notify(notifId(id), n)
    }

    fun showResult(ctx: Context, id: String, text: String) {
        if (!canPost(ctx)) return
        val n = NotificationCompat.Builder(ctx, CH_DONE)
            .setSmallIcon(R.drawable.ic_tms)
            .setContentTitle(text)
            .setTimeoutAfter(4000)
            .setAutoCancel(true)
            .setContentIntent(openApp(ctx, id))
            .build()
        NotificationManagerCompat.from(ctx).notify(notifId(id), n)
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) { Conn.registerPush(token) }

    override fun onMessageReceived(msg: RemoteMessage) {
        val d = msg.data
        when (d["type"]) {
            "prompt" -> Push.showPrompt(this, d)
            "done" -> Push.showDone(this, d)
        }
        runCatching { TileService.getUpdater(this).requestUpdate(TmsTile::class.java) }
    }
}

/** Notification button → answer, via WLAN or phone, never blind (fingerprint). */
class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        val fp = intent.getStringExtra("fp") ?: return
        val i = intent.getIntExtra("i", 0)
        NotificationManagerCompat.from(ctx).cancel(Push.notifId(id))
        val pending = goAsync()
        Thread {
            try {
                val reply = Links.oneShot(listOf(JSONObject().put("t", "answer").put("id", id).put("fp", fp).put("i", i).toString()), waitFor = "answer")
                val ok = reply?.let { runCatching { JSONObject(it).optBoolean("ok") }.getOrNull() }
                when {
                    reply == null -> Push.showResult(ctx, id, "Rechner nicht erreicht")
                    ok == false -> Push.showResult(ctx, id, when (runCatching { JSONObject(reply).optString("reason") }.getOrNull()) {
                        "changed" -> "Andere Frage offen · nichts getippt"
                        else -> "Schon beantwortet · nichts getippt"
                    })
                }
            } finally {
                pending.finish()
            }
        }.start()
    }
}

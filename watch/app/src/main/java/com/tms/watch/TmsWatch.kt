package com.tms.watch

import android.app.Application
import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging

/** Sets the connection up once per process — the app, a notification button or the tile may start it. */
class TmsWatch : Application() {
    override fun onCreate() {
        super.onCreate()
        Links.app = this
        loadSetup(this)
        Push.channels(this)
        FirebaseMessaging.getInstance().token.addOnSuccessListener { t -> Conn.registerPush(t) }
    }

    companion object {
        fun loadSetup(ctx: Context) {
            val prefs = ctx.getSharedPreferences("tms", Context.MODE_PRIVATE)
            Conn.configure(prefs.getString("url", "") ?: "", prefs.getString("token", "") ?: "")
            prefs.getString("route", null)?.let { r -> runCatching { Links.preferred = Route.valueOf(r) } }
        }
    }
}

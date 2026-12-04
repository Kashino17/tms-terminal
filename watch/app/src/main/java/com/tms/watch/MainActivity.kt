package com.tms.watch

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent

/**
 * Setup over adb (no typing a token on a watch):
 *   adb shell am start -n com.tms.terminal/com.tms.watch.MainActivity \
 *     --es url ws://192.168.10.41:8767 --es token <jwt>
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        readSetup(intent)
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        setContent { TmsApp() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readSetup(intent)
    }

    private fun readSetup(intent: Intent?) {
        val prefs = getSharedPreferences("tms", Context.MODE_PRIVATE)
        val url = intent?.getStringExtra("url")
        val token = intent?.getStringExtra("token")
        if (!url.isNullOrBlank() && !token.isNullOrBlank()) {
            prefs.edit().putString("url", url).putString("token", token).apply()
            Conn.stop()
        }
        TmsWatch.loadSetup(this)
        // From a notification or the tile: jump straight to that terminal.
        intent?.getStringExtra("open")?.let { Conn.requestOpen(it) }
    }

    override fun onStart() {
        super.onStart()
        Conn.start()
    }

    override fun onStop() {
        super.onStop()
        getSharedPreferences("tms", Context.MODE_PRIVATE).edit().putString("route", Links.preferred.name).apply()
        Conn.stop()
    }
}

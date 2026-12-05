package com.tms.terminal.bubble

import android.content.Context
import android.content.SharedPreferences

/**
 * Bubble settings shared between two processes:
 *  - the TMS app process (DictationBubbleModule) owns "tms_bubble":
 *    server, token, enabled, wakeAt, snoozeReq (pause from the app);
 *  - the small ":bubble" process (accessibility + keep-alive service) owns
 *    "tms_bubble_state": snooze and position.
 * Each process writes only its own file, so neither overwrites the other's
 * keys. MODE_MULTI_PROCESS makes every access re-check the file on disk, so
 * changes from the other process are picked up (a cheap stat when unchanged).
 */
class BubbleConfig(private val context: Context) {
    @Suppress("DEPRECATION")
    private fun open(name: String): SharedPreferences =
        context.getSharedPreferences(name, Context.MODE_PRIVATE or Context.MODE_MULTI_PROCESS)

    private val app: SharedPreferences get() = open("tms_bubble")
    private val state: SharedPreferences get() = open("tms_bubble_state")

    val host: String get() = app.getString("host", "") ?: ""
    val port: Int get() = app.getInt("port", 8767)
    val token: String get() = app.getString("token", "") ?: ""
    val enhance: Boolean get() = app.getBoolean("enhance", false)
    var enabled: Boolean
        get() = app.getBoolean("enabled", true)
        set(v) { app.edit().putBoolean("enabled", v).apply() }

    /** Effective snooze end (0 = awake). Written by the bubble; the app ends it via [wake]. */
    var snoozedUntil: Long
        get() {
            val wakeAt = app.getLong("wakeAt", 0L)
            // From the bubble itself (long press) or from the app's settings ([snooze]);
            // a later wake ends both.
            return maxOf(BubbleRules.effectiveSnooze(state.getLong("snoozedUntil", 0L), wakeAt),
                BubbleRules.effectiveSnooze(app.getLong("snoozeReq", 0L), wakeAt))
        }
        set(v) { state.edit().putLong("snoozedUntil", v).apply() }

    /** Last show/hide decision of the bubble ("why"), written by the bubble only when it changes. */
    fun recordCheck(text: String, at: Long) { state.edit().putString("check", text).putLong("checkAt", at).apply() }
    val lastCheck: String get() = state.getString("check", "") ?: ""
    val lastCheckAt: Long get() = state.getLong("checkAt", 0L)

    /** Called from the app process: ends a running snooze without touching the bubble's file. */
    fun wake() { app.edit().putLong("wakeAt", System.currentTimeMillis()).apply() }

    /** Called from the app process: snoozes like a long press (15 min), without touching the bubble's file. */
    fun snooze() { app.edit().putLong("snoozeReq", BubbleRules.snoozeUntil(System.currentTimeMillis())).apply() }

    // Position: older versions kept it in "tms_bubble" — read that as the default once.
    var x: Int
        get() = state.getInt("x", app.getInt("x", -1))
        set(v) { state.edit().putInt("x", v).apply() }
    var y: Int
        get() = state.getInt("y", app.getInt("y", -1))
        set(v) { state.edit().putInt("y", v).apply() }

    // ── Rem everywhere (the Rem bubble outside TMS) ──
    /** Settings switch "Rem überall" (app writes, opt-in). */
    var remEverywhere: Boolean
        get() = app.getBoolean("remEverywhere", false)
        set(v) { app.edit().putBoolean("remEverywhere", v).apply() }
    /** Settings switch "Meldungen vorlesen": Rem speaks up when a terminal is done or waits (default on). */
    var remAnnounce: Boolean
        get() = app.getBoolean("remAnnounce", true)
        set(v) { app.edit().putBoolean("remAnnounce", v).apply() }
    /** Rem's own sleep (X target) and position — the bubble process writes these. */
    var remSnoozedUntil: Long
        get() = state.getLong("remSnoozedUntil", 0L)
        set(v) { state.edit().putLong("remSnoozedUntil", v).apply() }
    var remX: Int
        get() = state.getInt("remX", -1)
        set(v) { state.edit().putInt("remX", v).apply() }
    var remY: Int
        get() = state.getInt("remY", -1)
        set(v) { state.edit().putInt("remY", v).apply() }

    val isConfigured: Boolean get() = host.isNotEmpty() && token.isNotEmpty()

    fun configure(host: String, port: Int, token: String, enhance: Boolean) {
        app.edit().putString("host", host).putInt("port", port).putString("token", token)
            .putBoolean("enhance", enhance).apply()
    }
}

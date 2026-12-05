package com.tms.terminal.rem

/** When the Rem bubble shows outside the app, and who owns the microphone. */
object RemRules {
    const val SNOOZE_MS = 15 * 60_000L

    enum class Mic { NONE, DICTATION, REM }

    /**
     * Visible while "Rem überall" is on, a server is set up and TMS is not in front
     * (inside the app the Rem circle takes over). A hold or answer that is running
     * finishes first; the X target puts her to sleep for [SNOOZE_MS].
     */
    fun visible(enabled: Boolean, configured: Boolean, appForeground: Boolean,
                snoozedUntil: Long, now: Long, busy: Boolean, locked: Boolean = false): Boolean {
        if (!enabled || !configured) return false
        // Never on the lock screen — not even mid-answer: locked means she is off (and costs nothing).
        if (locked) return false
        if (busy) return true
        if (appForeground) return false
        return now >= snoozedUntil
    }

    fun snoozeUntil(now: Long): Long = now + SNOOZE_MS

    /** One recorder at a time: a running dictation keeps the mic, Rem gets it only while held. */
    fun micOwner(dictationRecording: Boolean, remHolding: Boolean): Mic = when {
        dictationRecording -> Mic.DICTATION
        remHolding -> Mic.REM
        else -> Mic.NONE
    }

    fun mayHold(dictationRecording: Boolean): Boolean = !dictationRecording

    /**
     * The app in front after a window event. Keyboard windows (SoftInputWindow) and the
     * status bar / notification shade (systemui) open on top of an app without replacing it.
     */
    fun frontPackage(current: String?, eventPackage: String?, eventClass: String?, ownPackage: String = "com.tms.terminal"): String? = when {
        eventPackage.isNullOrEmpty() -> current
        eventClass?.endsWith("SoftInputWindow") == true -> current
        eventPackage == "com.android.systemui" -> current
        // Our own overlay windows (Rem's circle and talk window, the dictation bubble) belong to
        // our package too: only a real activity of ours means TMS is in front.
        eventPackage == ownPackage && eventClass?.endsWith("Activity") != true -> current
        else -> eventPackage
    }

    fun isTms(front: String?, ownPackage: String): Boolean = front == ownPackage

    /** An app's window on screen: its layer (higher = more on top) and package, if readable. */
    data class AppWindow(val layer: Int, val pkg: String?)

    /**
     * The app in front, from the window list itself (only TYPE_APPLICATION windows are handed
     * in: keyboards, overlays, the status bar and system dialogs are other types). Single window
     * events lied: every toast, edge panel or keyboard looked like a new app, and the bubble
     * popped up inside TMS (field 05.12.). TMS anywhere on screen (split view) counts as in front.
     */
    fun frontFromWindows(apps: List<AppWindow>, current: String?, ownPackage: String): String? {
        val known = apps.filter { !it.pkg.isNullOrEmpty() }
        if (known.isEmpty()) return current
        if (known.any { it.pkg == ownPackage }) return ownPackage
        return known.maxByOrNull { it.layer }!!.pkg
    }
}

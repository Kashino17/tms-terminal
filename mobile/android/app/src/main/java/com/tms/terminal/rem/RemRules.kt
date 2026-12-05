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
                snoozedUntil: Long, now: Long, busy: Boolean): Boolean {
        if (!enabled || !configured) return false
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
}

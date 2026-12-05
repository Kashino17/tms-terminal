package com.tms.terminal.rem

import org.junit.Assert.*
import org.junit.Test

class RemRulesTest {
    private fun vis(enabled: Boolean = true, configured: Boolean = true, fg: Boolean = false,
                    snoozed: Long = 0, now: Long = 1_000, busy: Boolean = false) =
        RemRules.visible(enabled, configured, fg, snoozed, now, busy)

    // Spec: visible when "Rem überall" is on and TMS is NOT in front (in the app the Rem circle takes over).
    @Test fun visibleOutsideTheApp() = assertTrue(vis())
    @Test fun hiddenInsideTheApp() = assertFalse(vis(fg = true))
    @Test fun hiddenWhenSwitchedOff() = assertFalse(vis(enabled = false))
    @Test fun hiddenWithoutServer() = assertFalse(vis(configured = false))
    @Test fun sleepsAfterTheXTarget() {
        val until = RemRules.snoozeUntil(1_000)
        assertFalse(vis(snoozed = until, now = 2_000))
        assertTrue(vis(snoozed = until, now = until))
    }
    // A hold or her answer that is running finishes, even if TMS comes to the front meanwhile.
    @Test fun runningTalkStaysVisible() = assertTrue(vis(fg = true, busy = true))
    @Test fun switchedOffWinsOverBusy() = assertFalse(vis(enabled = false, busy = true))

    // Dictation bubble and Rem share the mic: only one records, whoever started first.
    @Test fun dictationKeepsTheMic() = assertEquals(RemRules.Mic.DICTATION, RemRules.micOwner(dictationRecording = true, remHolding = true))
    @Test fun remHoldsTheMic() = assertEquals(RemRules.Mic.REM, RemRules.micOwner(dictationRecording = false, remHolding = true))
    @Test fun nobodyRecords() = assertEquals(RemRules.Mic.NONE, RemRules.micOwner(dictationRecording = false, remHolding = false))
    @Test fun noRemHoldDuringDictation() {
        assertFalse(RemRules.mayHold(dictationRecording = true))
        assertTrue(RemRules.mayHold(dictationRecording = false))
    }
}

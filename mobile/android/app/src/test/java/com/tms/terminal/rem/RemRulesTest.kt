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

    // Which app is in front, from window events: the keyboard and the status bar are not an app switch.
    @Test fun windowEventsTrackTheFrontApp() {
        assertEquals("com.whatsapp", RemRules.frontPackage("com.tms.terminal", "com.whatsapp", "com.whatsapp.HomeActivity"))
        assertEquals("com.tms.terminal", RemRules.frontPackage("com.tms.terminal", "com.samsung.android.honeyboard", "android.inputmethodservice.SoftInputWindow"))
        assertEquals("com.tms.terminal", RemRules.frontPackage("com.tms.terminal", "com.android.systemui", "android.widget.FrameLayout"))
        assertEquals("com.tms.terminal", RemRules.frontPackage("com.tms.terminal", null, null))
        assertEquals(null, RemRules.frontPackage(null, "com.android.systemui", null))
    }

    // Field 05.12.: Rem's own circle/talk window (and the dictation bubble) are windows of our
    // package — taking them for "TMS in front" hid the circle as soon as it showed or was touched.
    @Test fun ownOverlayWindowsAreNotTmsInFront() {
        assertEquals("com.whatsapp", RemRules.frontPackage("com.whatsapp", "com.tms.terminal", "android.widget.FrameLayout"))
        assertEquals("com.whatsapp", RemRules.frontPackage("com.whatsapp", "com.tms.terminal", "com.tms.terminal.rem.RemCircleView"))
        assertEquals("com.whatsapp", RemRules.frontPackage("com.whatsapp", "com.tms.terminal", null))
        assertEquals("com.tms.terminal", RemRules.frontPackage("com.whatsapp", "com.tms.terminal", "com.tms.terminal.MainActivity"))
        assertEquals("com.tms.terminal", RemRules.frontPackage("com.whatsapp", "com.tms.terminal", "com.tms.terminal.AdhanFullscreenActivity"))
    }
    @Test fun tmsInFront() {
        assertTrue(RemRules.isTms("com.tms.terminal", "com.tms.terminal"))
        assertFalse(RemRules.isTms("com.whatsapp", "com.tms.terminal"))
        assertFalse(RemRules.isTms(null, "com.tms.terminal"))
    }
}

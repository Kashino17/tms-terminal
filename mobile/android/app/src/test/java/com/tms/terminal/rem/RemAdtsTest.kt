package com.tms.terminal.rem

import org.junit.Assert.*
import org.junit.Test

class RemAdtsTest {
    // The server decodes the growing file like the expo-av recording: AAC-LC, 16 kHz, mono, ADTS frames.
    @Test fun headerFor16kMonoLc() {
        val h = RemAdts.header(100)
        assertEquals(7, h.size)
        assertEquals(0xFF, h[0].toInt() and 0xFF)
        assertEquals(0xF1, h[1].toInt() and 0xFF)          // MPEG-4, layer 0, no CRC
        assertEquals(1, (h[2].toInt() and 0xC0) shr 6)      // profile LC (2) - 1
        assertEquals(8, (h[2].toInt() and 0x3C) shr 2)      // 16 000 Hz
        val chan = ((h[2].toInt() and 1) shl 2) or ((h[3].toInt() and 0xC0) shr 6)
        assertEquals(1, chan)
        val len = ((h[3].toInt() and 3) shl 11) or ((h[4].toInt() and 0xFF) shl 3) or ((h[5].toInt() and 0xE0) shr 5)
        assertEquals(107, len)                              // frame length includes the header
    }

    @Test fun levelOfSilenceAndFullScale() {
        assertEquals(-160.0, RemAdts.dbfs(ShortArray(160), 160), 0.01)
        val full = ShortArray(160) { Short.MAX_VALUE }
        assertEquals(0.0, RemAdts.dbfs(full, 160), 0.1)
        val half = ShortArray(160) { (Short.MAX_VALUE / 2).toShort() }
        assertEquals(-6.0, RemAdts.dbfs(half, 160), 0.1)
    }
}

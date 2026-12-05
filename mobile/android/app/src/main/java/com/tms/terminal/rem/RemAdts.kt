package com.tms.terminal.rem

import kotlin.math.log10
import kotlin.math.sqrt

/** Pure helpers of Rem's recorder (unit-tested): ADTS framing and the level. */
object RemAdts {
    const val RATE = 16_000
    private const val FREQ_IDX_16K = 8
    private const val PROFILE_LC = 2
    private const val CHANNELS = 1

    /** 7-byte ADTS header for one AAC-LC frame of [payload] bytes (16 kHz mono). */
    fun header(payload: Int): ByteArray {
        val len = payload + 7
        return byteArrayOf(
            0xFF.toByte(),
            0xF1.toByte(),
            (((PROFILE_LC - 1) shl 6) or (FREQ_IDX_16K shl 2) or (CHANNELS shr 2)).toByte(),
            (((CHANNELS and 3) shl 6) or (len shr 11)).toByte(),
            ((len and 0x7FF) shr 3).toByte(),
            (((len and 7) shl 5) or 0x1F).toByte(),
            0xFC.toByte(),
        )
    }

    /** RMS level of [n] samples in dBFS (silence = -160, like expo-av's metering). */
    fun dbfs(buf: ShortArray, n: Int): Double {
        if (n <= 0) return -160.0
        var sum = 0.0
        for (i in 0 until n) { val v = buf[i] / 32767.0; sum += v * v }
        val rms = sqrt(sum / n)
        return if (rms <= 1e-8) -160.0 else maxOf(-160.0, 20 * log10(rms))
    }
}

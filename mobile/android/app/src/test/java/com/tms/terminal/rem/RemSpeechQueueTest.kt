package com.tms.terminal.rem

import org.junit.Assert.*
import org.junit.Test

class RemSpeechQueueTest {
    private class FakeSound(val seq: Int, val log: MutableList<String>) : RemSound {
        var end: (() -> Unit)? = null
        var released = false
        override fun play(onEnd: () -> Unit) { log += "play $seq"; end = onEnd }
        override fun release() { released = true }
    }

    private val log = mutableListOf<String>()
    private val sounds = mutableMapOf<Int, FakeSound>()
    private var idle = 0
    private val q = RemSpeechQueue(
        load = { p -> FakeSound(p.seq, log).also { sounds[p.seq] = it } },
        onPlayed = { p -> log += "shown ${p.seq} ${p.text}" },
        onIdle = { idle++ },
    )
    private fun piece(seq: Int, last: Boolean = false, turn: Int = 1, audio: String = "mp3") =
        RemPiece(turn = turn, seq = seq, text = "t$seq", audio = audio, last = last)

    @Test fun outOfOrderArrivalPlaysInSeqOrder() {
        q.push(piece(1)); q.push(piece(2, last = true))
        assertTrue("seq 0 fehlt noch", log.isEmpty())
        q.push(piece(0))
        assertEquals(listOf("shown 0 t0", "play 0"), log)
        sounds[0]!!.end!!(); sounds[1]!!.end!!()
        assertEquals(listOf("shown 0 t0", "play 0", "shown 1 t1", "play 1", "shown 2 t2", "play 2"), log)
    }

    @Test fun lastEmptiesTheQueue() {
        q.push(piece(0)); q.push(piece(1, last = true))
        assertTrue(q.busy)
        sounds[0]!!.end!!(); sounds[1]!!.end!!()
        assertFalse(q.busy)
        assertEquals(1, idle)
        assertTrue(sounds.values.all { it.released })
    }

    @Test fun stopDropsTheRest() {
        q.push(piece(0)); q.push(piece(1)); q.push(piece(2, last = true))
        q.stop()
        assertTrue(sounds.values.all { it.released })
        sounds[0]!!.end!!()   // a late end from the stopped sound
        assertEquals(listOf("shown 0 t0", "play 0"), log)
        assertFalse(q.busy)
    }

    @Test fun pieceWithoutSoundIsShownAndSkipped() {
        q.push(piece(0, audio = "")); q.push(piece(1, last = true))
        assertEquals(listOf("shown 0 t0", "shown 1 t1", "play 1"), log)
        assertNull("nichts geladen für einen stummen Teil", sounds[0])
    }

    @Test fun aNewerTurnReplacesTheOldAndOldPiecesAreIgnored() {
        q.push(piece(0, turn = 1)); q.push(piece(1, turn = 1))
        q.push(piece(0, turn = 2))
        assertTrue(sounds[1]!!.released)
        q.push(piece(2, turn = 1))   // a straggler of the old turn
        assertEquals(listOf("shown 0 t0", "play 0", "shown 0 t0", "play 0"), log)
        sounds[0]!!.end!!()
        assertEquals("die alte Wiedergabe beendet nichts im neuen Zug", 4, log.size)
    }

    @Test fun duplicatesAreIgnored() {
        q.push(piece(0)); q.push(piece(0))
        assertEquals(listOf("shown 0 t0", "play 0"), log)
    }
}

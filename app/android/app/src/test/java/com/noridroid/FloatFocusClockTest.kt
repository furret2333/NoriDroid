package com.noridroid

import org.junit.Assert.*
import org.junit.Test

class FloatFocusClockTest {
    @Test fun countdownExpiresAtItsMonotonicDeadlineAndOmitsGoals() {
        val timer = requireNotNull(FloatFocusClock.fromSnapshot(
            """{"phase":"focus","paused":false,"remainingMs":60001,"goal":"private"}""", 100))
        val label = requireNotNull(timer.display(100))
        assertEquals(2L, label.minutes)
        assertEquals(1L, label.nextIn)
        assertEquals("2′", label.text(true))
        assertFalse(label.accessible.contains("private"))
        assertEquals(1L, timer.display(101)?.minutes)
        assertNull(timer.display(60101))
        assertNull(timer.display(99))
    }

    @Test fun countUpRoundsDownAndSchedulesOnlyChanges() {
        val timer = requireNotNull(FloatFocusClock.fromSnapshot(
            """{"phase":"countUp","paused":false,"elapsedMs":119990}""", 200))
        assertEquals(10L, timer.display(200)?.nextIn)
        assertEquals("↑2′", timer.display(210)?.text(true))
        assertEquals(60_000L, timer.display(210)?.nextIn)
    }

    @Test fun inactiveOrUncertainSessionsStayHidden() {
        for (raw in listOf(
            """{"phase":"focus","paused":true,"remainingMs":60000}""",
            """{"phase":"countUp","paused":false,"elapsedMs":1,"rebootPending":true}""",
            """{"phase":"break","paused":false,"remainingMs":60000}""",
            """{"phase":"idle","paused":false}""",
            """{"phase":"focus","paused":false,"remainingMs":0}"""
        )) assertNull(FloatFocusClock.fromSnapshot(raw, 0))
    }
}

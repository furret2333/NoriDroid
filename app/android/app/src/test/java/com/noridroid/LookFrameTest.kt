package com.noridroid

import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer

class LookFrameTest {
    @Test fun excludesFullScreenRotationUnknownAndOversize() {
        val display = LookScreen(1080, 2400, 0, 420)
        assertFalse(display.permits(1080, 2400))
        assertFalse(display.permits(2400, 1080))
        assertFalse(display.permits(0, 0))
        assertFalse(display.permits(1081, 200))
        assertFalse(display.copy(density = 0).permits(540, 960))
        assertTrue(display.permits(1080, 1200))
        assertEquals(540 to 960, display.scaled(540, 960))
        assertEquals(640 to 1280, display.scaled(960, 1920))
    }

    @Test fun bubbleUsesOnlyTheExplicitDisplayAndLimitsItsLongestEdge() {
        val display = LookScreen(1080, 2400, 0, 420)
        assertTrue(display.matchesDisplay(1080, 2400))
        assertFalse(display.matchesDisplay(2400, 1080))
        assertFalse(display.matchesDisplay(1080, 1200))
        assertFalse(display.copy(density = 0).matchesDisplay(1080, 2400))
        assertThrows(IllegalArgumentException::class.java) { display.scaled(1080, 2400) }
        assertThrows(IllegalArgumentException::class.java) { display.scaled(1080, 1200, bubble = true) }
        assertEquals(432 to 960, display.scaled(1080, 2400, bubble = true))
        assertEquals(960 to 432, LookScreen(2400, 1080, 1, 420).scaled(2400, 1080, bubble = true))
    }

    @Test fun mapsConfirmedSplitOnlyForCurrentFrame() {
        val screen = LookScreen(1080, 3200, 0, 420)
        val owner = FloatingBounds(0, 0, 1080, 1260)
        val split = requireNotNull(screen.split(owner, 1080, 1920))
        assertEquals(FloatingBounds(0, 1280, 1080, 3200), split)
        val frame = LookTarget("12", screen, owner, split)
        fun select(id: String = "12", x: Double = .25, w: Double = .5) =
            frame.select(id, x, .25, w, .5)
        assertEquals(FloatingBounds(270, 1760, 810, 2720), select())
        assertNull(select("11"))
        assertNull(select(x = Double.NaN))
        assertNull(select(x = -.1))
        assertNull(select(w = .9))
        assertNull(select(w = 0.0))
        assertNull(screen.split(owner, 1080, 2000))
        assertNull(screen.split(owner, 950, 1920))
        assertNull(screen.split(owner, 1080, 900))
        assertEquals(FloatingBounds(0, 0, 500, 3200),
            screen.split(FloatingBounds(520, 0, 1080, 3200), 500, 3200))
        assertNotEquals(frame, frame.copy(screen = screen.copy(rotation = 1)))
        assertNotEquals(frame, frame.copy(screen = screen.copy(density = 440)))
    }

    @Test fun modelAvoidsTheSelectionWithoutResizingItsCanvas() {
        val frame = FloatingFrame(430, 480, 220, 320)
        val area = FloatingBounds(400, 440, 710, 790)
        val next = avoidSelection(frame, FloatingBounds(0, 0, 1080, 2100), area, 16)
        assertEquals(frame.width, next.width)
        assertEquals(frame.height, next.height)
        assertTrue(next.x + frame.width <= area.left - 16 || next.x >= area.right + 16 ||
            next.y + frame.height <= area.top - 16 || next.y >= area.bottom + 16)
    }

    @Test fun visibleRowsMayHavePaddingButFinalPaddingIsOptional() {
        val input = ByteBuffer.wrap(byteArrayOf(90, 1, 2, 3, 4, 99, 99, 99, 99, 5, 6, 7, 8))
        input.position(1)
        val output = visibleRgba(input, 1, 2, 8, 4)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5, 6, 7, 8), output.array())
        assertEquals(1, input.position())
        assertEquals(0, output.position())
        assertThrows(IllegalArgumentException::class.java) { visibleRgba(input, 1, 3, 8, 4) }
        assertThrows(IllegalArgumentException::class.java) { visibleRgba(input, 1, 2, 8, 3) }
        assertThrows(IllegalArgumentException::class.java) { visibleRgba(input, 2, 2, 4, 4) }
    }
}

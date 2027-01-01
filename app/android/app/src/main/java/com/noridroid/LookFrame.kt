package com.noridroid

import java.nio.ByteBuffer

/** Screen dimensions are physical pixels, not the current split-screen activity bounds. */
internal data class LookScreen(val width: Int, val height: Int, val rotation: Int, val density: Int) {
    fun permits(w: Int, h: Int): Boolean {
        if (width <= 0 || height <= 0 || density <= 0 || w !in 2..width || h !in 2..height) return false
        return w != width || h != height
    }
    // The bubble requests the default display explicitly. Never relax the main panel's split check.
    fun matchesDisplay(w: Int, h: Int) = density > 0 && w >= 2 && h >= 2 && w == width && h == height

    fun scaled(w: Int, h: Int, bubble: Boolean = false): Pair<Int, Int> {
        require(if (bubble) matchesDisplay(w, h) else permits(w, h))
        val limit = if (bubble) 960.0 else 1280.0
        val scale = minOf(1.0, limit / maxOf(w, h))
        return maxOf(1, (w * scale).toInt()) to maxOf(1, (h * scale).toInt())
    }
}

/** Some producers leave out the final row's padding. Copy exactly the visible RGBA bytes. */
internal fun visibleRgba(source: ByteBuffer, width: Int, height: Int, stride: Int, pixelStride: Int): ByteBuffer {
    require(width in 1..1280 && height in 1..1280 && pixelStride == 4)
    val line = width * pixelStride
    require(stride >= line && (height - 1L) * stride + line <= source.remaining().toLong())
    val input = source.duplicate()
    val start = input.position()
    val output = ByteBuffer.allocate(line * height)
    for (row in 0 until height) {
        val offset = start + stride * row
        input.limit(offset + line)
        input.position(offset)
        output.put(input)
    }
    output.flip()
    return output
}

// A projection gives a size, never a global origin. Accept only complementary,
// edge-aligned panes with a narrow divider, after the user identifies the other pane.
internal fun LookScreen.split(owner: FloatingBounds, w: Int, h: Int): FloatingBounds? {
    if (!permits(w, h) || owner.left < 0 || owner.top < 0 || owner.right > width ||
        owner.bottom > height || owner.right <= owner.left || owner.bottom <= owner.top) return null
    val gap = 0..(density * 16 / 160)
    if (owner.width == width && w == width && height - owner.height - h in gap) {
        if (owner.top == 0) return FloatingBounds(0, height - h, width, height)
        if (owner.bottom == height) return FloatingBounds(0, 0, width, h)
    }
    if (owner.height == height && h == height && width - owner.width - w in gap) {
        if (owner.left == 0) return FloatingBounds(width - w, 0, width, height)
        if (owner.right == width) return FloatingBounds(0, 0, w, height)
    }
    return null
}

internal data class LookTarget(val lease: String, val screen: LookScreen, val owner: FloatingBounds,
    val pane: FloatingBounds) {
    fun select(version: String, x: Double, y: Double, w: Double, h: Double): FloatingBounds? {
        if (lease != version || x !in 0.0..1.0 || y !in 0.0..1.0 ||
            w !in .01..1.0 || h !in .01..1.0 || x + w > 1 || y + h > 1) return null
        val left = pane.left + (pane.width * x).toInt()
        val top = pane.top + (pane.height * y).toInt()
        val right = pane.left + kotlin.math.ceil(pane.width * (x + w)).toInt()
        val bottom = pane.top + kotlin.math.ceil(pane.height * (y + h)).toInt()
        return FloatingBounds(left, top, right, bottom)
    }
}

internal fun avoidSelection(model: FloatingFrame, screen: FloatingBounds, area: FloatingBounds, gap: Int): FloatingFrame {
    val choices = listOf(model.copy(x = area.left - gap - model.width), model.copy(x = area.right + gap),
        model.copy(y = area.top - gap - model.height), model.copy(y = area.bottom + gap))
    return choices.maxBy { candidate ->
        val width = minOf(screen.right, candidate.x + candidate.width) - maxOf(screen.left, candidate.x)
        val height = minOf(screen.bottom, candidate.y + candidate.height) - maxOf(screen.top, candidate.y)
        width.coerceAtLeast(0).toLong() * height.coerceAtLeast(0)
    }
}

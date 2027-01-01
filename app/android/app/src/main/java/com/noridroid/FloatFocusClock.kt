package com.noridroid

import org.json.JSONObject

/** Minute precision for display only. Never retain the goal, event log or a second editable timer. */
internal class FloatFocusClock private constructor(
    private val up: Boolean,
    private val value: Long,
    private val sampledAt: Long
) {
    data class Label(val minutes: Long, val up: Boolean, val nextIn: Long) {
        val accessible get() = if (up) "已专注 $minutes 分钟" else "专注剩余 $minutes 分钟"
        fun text(folded: Boolean): String {
            val prefix = if (folded) (if (up) "↑" else "") else if (up) "已专注 " else "剩余 "
            return prefix + (if (minutes > 999) "999+" else "$minutes′")
        }
    }

    fun display(now: Long): Label? {
        val passed = now - sampledAt
        if (passed < 0) return null
        if (up) {
            val elapsed = value + passed
            if (elapsed < 0) return null
            return Label(elapsed / MINUTE, true, MINUTE - elapsed % MINUTE)
        }
        val remaining = value - passed
        if (remaining <= 0) return null
        return Label((remaining - 1) / MINUTE + 1, false, (remaining - 1) % MINUTE + 1)
    }

    companion object {
        private const val MINUTE = 60_000L
        fun fromSnapshot(raw: String, sampledAt: Long): FloatFocusClock? {
            val state = JSONObject(raw)
            if (state.optBoolean("paused", true) || state.optBoolean("rebootPending")) return null
            return when (state.optString("phase")) {
                "countUp" -> state.optLong("elapsedMs", -1).takeIf { it >= 0 }
                    ?.let { FloatFocusClock(true, it, sampledAt) }
                "focus" -> state.optLong("remainingMs", 0).takeIf { it in 1L..(120 * MINUTE) }
                    ?.let { FloatFocusClock(false, it, sampledAt) }
                else -> null
            }
        }
    }
}

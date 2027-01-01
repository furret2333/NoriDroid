package com.noridroid

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors

/** A passive child of the existing window, including the folded hem. No touch region of its own. */
internal class FloatFocusIndicator(
    private val context: Context,
    private val screenChanged: (Boolean) -> Unit
) : AutoCloseable {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val prefs = context.getSharedPreferences("pomo_engine", Context.MODE_PRIVATE)
    private var generation = 0L
    private var clock: FloatFocusClock? = null
    private var enabled = false
    private var folded = false
    private var closed = false
    private var registered = false
    private val tick = Runnable { draw() }

    // Only observe revision changes. All transitions and recovery still belong to PomodoroEngine.
    private val change = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == "revision" || key == null) refresh()
    }
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (!closed) screenChanged(intent.action == Intent.ACTION_SCREEN_OFF || blocked(context))
        }
    }
    private val badge = TextView(context).apply {
        isClickable = false
        isFocusable = false
        isLongClickable = false
        gravity = Gravity.CENTER
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        setTypeface(Typeface.DEFAULT, Typeface.BOLD)
        setTextColor(Color.rgb(211, 250, 246))
        background = GradientDrawable().apply {
            setColor(Color.argb(230, 15, 44, 60))
            cornerRadius = dp(12).toFloat()
        }
        visibility = View.GONE
    }
    private fun dp(value: Int) = (value * context.resources.displayMetrics.density + 0.5f).toInt()

    fun start() {
        registered = runCatching {
            val filter = IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            }
            ContextCompat.registerReceiver(context, screen, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
            true
        }.getOrDefault(false)
        if (registered) prefs.registerOnSharedPreferenceChangeListener(change)
        screenChanged(blocked(context))
    }

    fun attach(root: FrameLayout?, show: Boolean, hem: Boolean) {
        if (closed) return
        val wasEnabled = enabled
        enabled = registered && show && root != null
        if (!enabled) {
            generation++
            main.removeCallbacks(tick)
            clock = null
            badge.visibility = View.GONE
            (badge.parent as? FrameLayout)?.removeView(badge)
            return
        }
        val host = root ?: return
        if (badge.parent !== host || folded != hem) {
            (badge.parent as? FrameLayout)?.removeView(badge)
            folded = hem
            badge.textSize = if (hem) 10f else 11f
            val pad = dp(if (hem) 1 else 6)
            badge.setPadding(pad, dp(2), pad, dp(2))
            val params = FrameLayout.LayoutParams(
                if (hem) FrameLayout.LayoutParams.MATCH_PARENT else FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            ).apply { bottomMargin = dp(if (hem) 1 else 4) }
            host.addView(badge, params)
        }
        badge.bringToFront()
        if (!wasEnabled) refresh() else draw()
    }

    private fun refresh() {
        if (!enabled || closed) return
        val request = ++generation
        worker.execute {
            val reading = runCatching {
                val current = PomodoroEngine.state(context.applicationContext)
                FloatFocusClock.fromSnapshot(current, SystemClock.elapsedRealtime())
            }.getOrNull()
            main.post {
                if (!closed && enabled && generation == request) {
                    clock = reading
                    draw()
                }
            }
        }
    }

    private fun draw() {
        main.removeCallbacks(tick)
        val label = clock?.display(SystemClock.elapsedRealtime())
        if (!enabled || closed || label == null || blocked(context)) {
            badge.visibility = View.GONE
            return
        }
        badge.text = label.text(folded)
        badge.contentDescription = label.accessible
        badge.visibility = View.VISIBLE
        // Schedule only the next visible minute boundary. No timer reads between state changes.
        main.postDelayed(tick, label.nextIn)
    }

    override fun close() {
        attach(null, false, false)
        closed = true
        if (registered) {
            prefs.unregisterOnSharedPreferenceChangeListener(change)
            runCatching { context.unregisterReceiver(screen) }
        }
        worker.shutdown()
        main.removeCallbacksAndMessages(null)
    }

    companion object {
        fun blocked(context: Context): Boolean = runCatching {
            val guard = requireNotNull(context.getSystemService(KeyguardManager::class.java))
            guard.isKeyguardLocked || guard.isDeviceLocked ||
                !requireNotNull(context.getSystemService(PowerManager::class.java)).isInteractive
        }.getOrDefault(true)
    }
}

package com.noridroid

import android.content.Context
import android.graphics.PixelFormat
import android.os.Build
import android.util.Log
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.widget.TextView

/** A small, non-focusable overlay owned by the floating pet service. */
internal class FloatGreeting(private val context: Context, private val openChat: (Boolean) -> Unit) {
    private val manager = context.getSystemService(WindowManager::class.java)
    private val lines = context.resources.getStringArray(R.array.float_greeting_lines)
    private var nextLine = lines.indices.random()
    private var bubble: View? = null
    private val fade = Runnable {
        val view = bubble ?: return@Runnable
        view.animate().alpha(0f).scaleX(.98f).scaleY(.98f).setDuration(160)
            .setInterpolator(AccelerateInterpolator()).withEndAction { if (bubble === view) dismiss() }.start()
    }

    /** Returns true only on first appearance, so repeated taps never restart the model motion. */
    fun show(type: Int, model: FloatingBounds, screen: FloatingBounds): Boolean {
        val existing = bubble
        val view = existing ?: LayoutInflater.from(context).inflate(R.layout.float_greeting, null).apply {
            findViewById<TextView>(R.id.greeting_line).text = lines[nextLine]
            findViewById<View>(R.id.greeting_chat).setOnClickListener { dismiss(); openChat(false) }
            findViewById<View>(R.id.greeting_look).setOnClickListener { dismiss(); openChat(true) }
        }
        if (existing == null) {
            val dp = context.resources.displayMetrics.density
            val width = (300 * dp).toInt().coerceIn(1, screen.width)
            view.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(screen.height, View.MeasureSpec.AT_MOST))
            val frame = placeFloatGreeting(model, screen, width, view.measuredHeight, (5 * dp).toInt())
            val params = WindowManager.LayoutParams(frame.width, frame.height, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT).apply {
                gravity = Gravity.TOP or Gravity.LEFT
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setFitInsetsTypes(0)
                x = frame.x
                y = frame.y
                windowAnimations = 0
            }
            view.alpha = 0f
            view.scaleX = .96f
            view.scaleY = .96f
            view.pivotY = if (frame.y < model.top) frame.height.toFloat() else 0f
            try {
                manager.addView(view, params)
            } catch (error: RuntimeException) {
                Log.w("FloatGreeting", "Cannot display greeting", error)
                return false
            }
            bubble = view
            nextLine = (nextLine + 1) % lines.size
        }
        view.removeCallbacks(fade)
        view.animate().withEndAction(null).cancel()
        view.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(190)
            .setInterpolator(DecelerateInterpolator()).start()
        val timeout = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            context.getSystemService(AccessibilityManager::class.java).getRecommendedTimeoutMillis(4500,
                AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS)
        } else 4500
        view.postDelayed(fade, timeout.toLong())
        return existing == null
    }

    fun dismiss() {
        val view = bubble ?: return
        bubble = null
        view.removeCallbacks(fade)
        view.animate().withEndAction(null).cancel()
        try { manager.removeViewImmediate(view) } catch (_: IllegalArgumentException) { /* Already detached. */ }
    }
}

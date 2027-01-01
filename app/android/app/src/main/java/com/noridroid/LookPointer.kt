package com.noridroid

import android.app.Activity
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.Display
import android.view.Gravity
import android.view.View
import android.view.WindowManager

/** Owned by the main activity. Only physical coordinates cross into the floating renderer. */
internal class LookPointer(private val activity: Activity) {
    private val main = Handler(Looper.getMainLooper())
    private var marker: View? = null
    private var lease = ""
    val showing get() = marker != null

    fun clear() {
        main.removeCallbacksAndMessages(null)
        val old = marker ?: return
        marker = null
        if (Build.VERSION.SDK_INT >= 34) LookService.onRelease(lease, null)
        runCatching { activity.windowManager.removeViewImmediate(old) }
        FloatService.follow(null)
        runCatching { activity.stopService(Intent(activity, FloatService::class.java)) }
    }

    fun show(frame: LookTarget, area: FloatingBounds) {
        clear()
        if (Build.VERSION.SDK_INT < 34) return
        fun valid() = !activity.isDestroyed && !activity.isFinishing && activity.hasWindowFocus() &&
            Settings.canDrawOverlays(activity) && target(activity, frame.lease) == frame
        if (!valid()) return
        val params = WindowManager.LayoutParams(area.width, area.height,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT).apply {
            gravity = Gravity.TOP or Gravity.LEFT
            x = area.left
            y = area.top
            alpha = .75f
            setFitInsetsTypes(0)
        }
        val outline = View(activity).apply {
            background = GradientDrawable().apply {
                setStroke((3 * activity.resources.displayMetrics.density).toInt(), 0xff41e6cd.toInt())
            }
        }
        runCatching {
            activity.windowManager.addView(outline, params)
            marker = outline
            lease = frame.lease
            LookService.onRelease(lease, ::clear)
            FloatService.startShow(activity)
            val until = SystemClock.uptimeMillis() + 4000
            val location = IntArray(2)
            main.post(object : Runnable {
                override fun run() {
                    if (marker !== outline) return
                    if (SystemClock.uptimeMillis() >= until || !valid()) return clear()
                    if (outline.isLaidOut) {
                        outline.getLocationOnScreen(location)
                        if (location[0] != area.left || location[1] != area.top ||
                            outline.width != area.width || outline.height != area.height) return clear()
                        FloatService.follow(area)
                    }
                    main.postDelayed(this, 80)
                }
            })
        }.onFailure { clear() }
    }

    companion object {
        fun target(activity: Activity, lease: String): LookTarget? {
            if (Build.VERSION.SDK_INT < 34 || !activity.isInMultiWindowMode ||
                activity.display?.displayId != Display.DEFAULT_DISPLAY) return null
            val rect = activity.windowManager.currentWindowMetrics.bounds
            return LookService.target(lease, FloatingBounds(rect.left, rect.top, rect.right, rect.bottom))
        }
    }
}

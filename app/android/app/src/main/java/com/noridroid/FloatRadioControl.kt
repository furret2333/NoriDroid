package com.noridroid

import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.Gravity
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Button

/** Main WebView only. The button holds a single-use playback ticket, never a title or a player. */
internal class FloatRadioControl(private val view: WebView, private val allowed: () -> Boolean) {
    private val windows = view.context.getSystemService(WindowManager::class.java)
    private var button: Button? = null

    @JavascriptInterface fun playing(ticket: Int) {
        view.post {
            clear()
            if (ticket <= 0 || !allowed() || FloatFocusIndicator.blocked(view.context)) return@post
            val density = view.resources.displayMetrics.density
            val size = (48 * density).toInt()
            val control = Button(view.context).apply {
                contentDescription = "暂停电台"
                text = "Ⅱ"
                textSize = 18f
                setPadding(0, 0, 0, 0)
                setTextColor(Color.WHITE)
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(Color.rgb(22, 87, 91))
                }
                setOnClickListener {
                    if (button === this && allowed()) FloatService.pauseRadio(view, ticket)
                    clear()
                }
            }
            val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
            val params = WindowManager.LayoutParams(size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT).apply {
                gravity = Gravity.END or Gravity.CENTER_VERTICAL
                x = (8 * density).toInt()
            }
            runCatching { windows?.addView(control, params); button = control }
        }
    }

    fun clear() {
        button?.let { runCatching { windows?.removeViewImmediate(it) } }
        button = null
    }
}

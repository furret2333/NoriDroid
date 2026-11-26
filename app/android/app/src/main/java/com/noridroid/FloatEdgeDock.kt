package com.noridroid

import android.graphics.Point
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageButton

/** Reuses the model's overlay. While folded, only the hem-sized window intercepts touch. */
internal class FloatEdgeDock {
    var origin: Point? = null
        private set
    private var tab: View? = null

    fun fold(edge: DockEdge, original: Point, screen: FloatingBounds, root: FrameLayout, model: View,
        params: WindowManager.LayoutParams, layout: () -> Boolean, onFolded: () -> Unit, restore: () -> Unit) {
        if (origin != null) return
        origin = original
        val density = model.resources.displayMetrics.density
        val width = (32 * density).toInt().coerceIn(1, screen.width)
        val height = (48 * density).toInt().coerceIn(1, screen.height)
        val side = if (edge == DockEdge.LEFT) -1 else 1
        model.animate().translationX(side * 20 * density).alpha(0f).setStartDelay(0)
            .setDuration(145).setInterpolator(DecelerateInterpolator()).withEndAction {
                if (origin !== original) return@withEndAction
                params.y = (params.y + (params.height - height) / 2).coerceIn(screen.top, screen.bottom - height)
                params.x = if (edge == DockEdge.LEFT) screen.left else screen.right - width
                params.width = width
                params.height = height
                if (!layout()) { restore(); return@withEndAction }
                val hem = ImageButton(root.context).apply {
                    setImageResource(R.drawable.float_coat_hem)
                    scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
                    scaleX = -side.toFloat()
                    setBackgroundColor(android.graphics.Color.TRANSPARENT)
                    setPadding(0, 0, 0, 0)
                    contentDescription = "让 Nori 回到原位"
                    setOnClickListener { restore() }
                }
                tab = hem
                root.addView(hem, FrameLayout.LayoutParams(width, height, Gravity.CENTER))
                hem.alpha = 0f
                hem.animate().alpha(1f).setDuration(110).start()
                onFolded()
            }.start()
    }

    fun clear(model: View?) {
        origin = null
        tab?.let { (it.parent as? FrameLayout)?.removeView(it) }
        tab = null
        model?.animate()?.withEndAction(null)?.cancel()
        model?.apply { alpha = 1f; translationX = 0f; rotation = 0f }
    }
}

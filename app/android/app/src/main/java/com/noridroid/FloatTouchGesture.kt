package com.noridroid

import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.animation.DecelerateInterpolator

/** Short-lived state for one desktop pointer gesture. Coordinates for a fling must stay in screen space. */
internal class FloatTouchGesture {
    private var tracker: VelocityTracker? = null
    private var target: View? = null
    private var direction = 0f
    private var leaning = false
    private val lean = Runnable {
        val view = target ?: return@Runnable
        leaning = true
        view.animate().rotation(direction * 2f).translationX(direction * 3f * view.resources.displayMetrics.density)
            .setStartDelay(0).setDuration(240).setInterpolator(DecelerateInterpolator()).start()
    }

    fun begin(view: View, event: MotionEvent, bodyCenterX: Float?) {
        clear()
        tracker = VelocityTracker.obtain()
        track(event)
        if (bodyCenterX == null) return
        target = view
        direction = if (event.rawX < bodyCenterX) -1f else 1f
        view.postDelayed(lean, 360L)
    }

    fun track(event: MotionEvent) {
        val velocity = tracker ?: return
        val screenEvent = MotionEvent.obtain(event)
        screenEvent.offsetLocation(event.rawX - event.x, event.rawY - event.y)
        velocity.addMovement(screenEvent)
        screenEvent.recycle()
    }

    fun horizontalSpeed(): Float {
        val velocity = tracker ?: return 0f
        velocity.computeCurrentVelocity(1000)
        return velocity.xVelocity
    }

    fun releaseLean(linger: Boolean): Boolean {
        val view = target ?: return false
        target = null
        view.removeCallbacks(lean)
        val held = leaning
        leaning = false
        if (held) view.animate().rotation(0f).translationX(0f).setStartDelay(if (linger) 85L else 0L)
            .setDuration(190).setInterpolator(DecelerateInterpolator()).start()
        return held
    }

    fun clear() {
        releaseLean(false)
        tracker?.recycle()
        tracker = null
    }
}

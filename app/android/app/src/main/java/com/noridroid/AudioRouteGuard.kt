package com.noridroid

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat

/** Only while audible. Never restart a speech queue or a playlist on focus gain. */
internal class AudioRouteGuard(private val page: WebView) : AutoCloseable {
    private val context = page.context
    private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    @Volatile
    private var held = false
    @Volatile
    private var closed = false
    private val main = Handler(Looper.getMainLooper())
    private val listener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change < 0 && held) interrupt()
    }
    private val modern = if (Build.VERSION.SDK_INT >= 26) {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setOnAudioFocusChangeListener(listener, main)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setWillPauseWhenDucked(true).build()
    } else null
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) interrupt()
        }
    }
    init {
        ContextCompat.registerReceiver(context, receiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED)
    }
    @Suppress("DEPRECATION")
    @Synchronized
    @JavascriptInterface fun audible(playing: Boolean): Boolean {
        if (closed) return false
        if (!playing) { release(); return true }
        if (held) return true
        // Called on the WebView bridge thread. Return denial directly so the JS player can stop
        // before another event or a delayed "gain" callback has a chance to restart playback.
        held = runCatching {
            val result = if (Build.VERSION.SDK_INT >= 26) manager.requestAudioFocus(modern!!)
                else manager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
            result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }.getOrDefault(false)
        return held
    }
    private fun interrupt() {
        if (closed) return
        release()
        main.post {
            if (!closed) page.evaluateJavascript("window.dispatchEvent(new Event('nori-audio-interrupted'))", null)
        }
    }
    @Suppress("DEPRECATION")
    @Synchronized
    private fun release() {
        if (!held) return
        held = false
        runCatching {
            if (Build.VERSION.SDK_INT >= 26) manager.abandonAudioFocusRequest(modern!!)
            else manager.abandonAudioFocus(listener)
        }
    }
    override fun close() {
        if (closed) return
        closed = true
        release()
        context.unregisterReceiver(receiver)
        page.removeJavascriptInterface("NoriAudioFocus")
    }
}

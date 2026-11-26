package com.noridroid

import android.content.Context
import android.content.Intent
import android.webkit.JavascriptInterface
import org.json.JSONObject

/** Private pending shares. Only the main WebView can preview and acknowledge them. */
class SharedTextInbox(context: Context) {
    private val prefs = context.getSharedPreferences("pending_text_shares", Context.MODE_PRIVATE)

    @Synchronized
    fun receive(intent: Intent?): Boolean {
        if (intent?.action != Intent.ACTION_SEND || intent.type != "text/plain") return false
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return false
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: return false
        if (text.isBlank()) return false
        val id = prefs.getLong("sequence", 0L) + 1
        return prefs.edit().putLong("sequence", id).putString("text:$id", text).commit()
    }

    @JavascriptInterface
    @Synchronized
    fun peek(): String {
        val id = prefs.all.keys.mapNotNull { it.removePrefix("text:").toLongOrNull() }.minOrNull() ?: return ""
        return JSONObject().put("id", id.toString()).put("text", prefs.getString("text:$id", "")).toString()
    }

    @JavascriptInterface
    @Synchronized
    fun acknowledge(id: String): Boolean {
        val key = "text:${id.toLongOrNull() ?: return false}"
        return prefs.contains(key) && prefs.edit().remove(key).commit()
    }
}

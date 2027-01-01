package com.noridroid

import android.app.Activity
import android.content.Intent
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** Main window, system document picker. The WebView cannot choose file paths or URIs. */
internal class TransferBridge(private val activity: Activity, private val view: WebView) {
    private val worker = Executors.newSingleThreadExecutor()
    private var output = StringBuilder()
    private val maxChars = 48_000_000
    @Volatile private var incoming = ""
    @Volatile private var pending = 0
    @Volatile private var closed = false
    private var ticket = ""
    private var save = false
    private var writing = false

    companion object {
        private val serial = AtomicInteger()
        private fun nextCode() = 28000 + (serial.incrementAndGet() and 0x3fff)
    }

    @Synchronized @JavascriptInterface
    fun append(offset: Int, part: String): Boolean {
        if (closed || pending != 0 || part.length > 131072 || offset < 0 || offset > maxChars - part.length) return false
        if (offset == 0) output = StringBuilder()
        if (offset != output.length) return false
        output.append(part)
        return true
    }
    @JavascriptInterface fun chunk(offset: Int): String {
        val raw = incoming
        if (offset !in raw.indices) return ""
        var end = minOf(offset + 131072, raw.length)
        if (end < raw.length && Character.isHighSurrogate(raw[end-1])) end--
        return raw.substring(offset, end)
    }
    @Synchronized @JavascriptInterface fun clear() {
        if (pending == 0) { incoming = ""; output = StringBuilder() }
    }
    @Synchronized @JavascriptInterface fun abandon(id: String) {
        if (ticket != id) return
        pending = 0
        ticket = ""
        writing = false
        clear()
    }
    @JavascriptInterface fun choose(id: String, saving: Boolean) = select(id, saving, false)
    @JavascriptInterface fun chooseOpml(id: String, saving: Boolean) = select(id, saving, true)
    private var opml = false

    @Synchronized private fun select(id: String, saving: Boolean, xml: Boolean): Boolean {
        if (xml && saving && output.length > 1_000_000) return false
        if (closed || pending != 0 || !id.matches(Regex("[0-9-]{1,48}")) || saving && output.isEmpty()) return false
        val code = nextCode()
        ticket = id
        pending = code
        save = saving
        opml = xml
        incoming = ""
        activity.runOnUiThread {
            if (!closed && pending == code) runCatching {
                val intent = Intent(if (saving) Intent.ACTION_CREATE_DOCUMENT else Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(if (!saving) "*/*" else if (xml) "text/xml" else "application/json")
                if (saving) intent.putExtra(Intent.EXTRA_TITLE, if (xml) "NoriDroid-radio.opml" else "NoriDroid-backup-" + System.currentTimeMillis() + ".json")
                activity.startActivityForResult(intent, code)
            }.onFailure { complete(code, "无法打开系统文件选择器") }
        }
        return true
    }

    @Synchronized fun result(request: Int, result: Int, intent: Intent?): Boolean {
        if (request != pending || request == 0 || closed || writing) return false
        val uri = intent?.data
        if (result != Activity.RESULT_OK || uri == null || uri.scheme != "content") {
            complete(request, "已取消")
            return true
        }
        writing = true
        val limit = if (opml) 1_000_000 else maxChars
        val data = if (save) output else null
        output = StringBuilder()
        worker.execute {
            try {
                if (closed || pending != request) return@execute
                if (data != null) {
                    requireNotNull(activity.contentResolver.openOutputStream(uri, "wt")).bufferedWriter(Charsets.UTF_8).use {
                        for (offset in 0 until data.length step 65536) {
                            require(!closed && pending == request)
                            it.append(data, offset, minOf(data.length, offset + 65536))
                        }
                    }
                    complete(request, "")
                } else {
                    val text = StringBuilder()
                    requireNotNull(activity.contentResolver.openInputStream(uri)).bufferedReader(Charsets.UTF_8).use { input ->
                        val block = CharArray(16384)
                        while (true) {
                            val n = input.read(block)
                            if (n < 0) break
                            require(!closed && pending == request && text.length + n <= limit)
                            text.append(block, 0, n)
                        }
                    }
                    complete(request, "", text.toString())
                }
            } catch (_: Exception) {
                complete(request, "文件读写失败，请检查剩余空间、文件大小和授权")
            }
        }
        return true
    }
    @Synchronized private fun complete(code: Int, error: String, raw: String = "") {
        if (code != pending || closed) return
        output = StringBuilder()
        pending = 0
        writing = false
        incoming = raw
        val payload = JSONObject().put("id", ticket).put("error", error).put("length", raw.length)
        ticket = ""
        view.post { if (!closed) view.evaluateJavascript("window.__noriTransferDone?.($payload)", null) }
    }
    @Synchronized fun close() {
        closed = true
        abandon(ticket)
        worker.shutdownNow()
    }
}

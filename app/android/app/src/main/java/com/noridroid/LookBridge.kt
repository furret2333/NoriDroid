package com.noridroid

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.util.concurrent.Executors

/** Each window owns only its own consent, frames and stop action. */
internal class LookBridge(private val activity: Activity, private val view: WebView, private val chat: ChatBridge) {
    private val owner = Any()
    private val bubble = activity as? FloatBubbleActivity
    private val worker = Executors.newSingleThreadExecutor()
    private val pointer = LookPointer(activity)
    val pointing get() = pointer.showing
    @Volatile private var frameId = 0L
    @Volatile private var target: LookTarget? = null

    @JavascriptInterface fun hideSelection() = activity.runOnUiThread { pointer.clear() }

    @JavascriptInterface fun point(lease: String, id: String, x: Double, y: Double, w: Double, h: Double) {
        val frame = target ?: return
        val area = frame.select(lease, x, y, w, h) ?: return
        activity.runOnUiThread {
            if (target === frame && frameId.toString() == id && chat.shouldStartFloatOnExit()) pointer.show(frame, area)
        }
    }

    private var open = false
    private var image: String? = null
    private var message = ""
    private var ticket = 0L
    private var pending = -1L
    private var closed = false
    private var code = -1

    @Synchronized
    @Suppress("DEPRECATION")
    fun receive(intent: Intent?) {
        if (closed || intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        if (intent.action == Intent.ACTION_SEND && intent.type?.startsWith("image/") == true) {
            stop()
            val uri = runCatching { intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) }.getOrNull()
            if (uri == null || uri.scheme != "content" || uri.authority == activity.packageName + ".chat.images") {
                message = "无法读取分享的图片"
                open = true
                notifyPage()
                return
            }
            val id = ticket
            worker.execute {
                val data = chat.compressImageForChat(uri)
                synchronized(this) {
                    if (!closed && ticket == id) {
                        image = data.optString("dataUrl").takeIf { data.optBoolean("ok") && it.startsWith("data:image/") }
                        if (image == null) message = "无法读取分享的图片"
                        open = true
                        notifyPage()
                    }
                }
            }
        } else if (intent.getBooleanExtra("nori_open_look", false)) {
            open = true
            notifyPage()
        }
    }

    @Synchronized fun openBubble() {
        open = true
        notifyPage()
    }

    private fun notifyPage() {
        view.post {
            if (!activity.isDestroyed && !activity.isFinishing) {
                view.evaluateJavascript("window.dispatchEvent(new Event('nori-open-look'))", null)
            }
        }
    }

    @Synchronized @JavascriptInterface fun opened(): Boolean = open.also { open = false }
    // Hide the unredacted source and OCR text in Android's recent tasks preview.
    @JavascriptInterface fun previewVisible(showing: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        activity.runOnUiThread {
            if (Build.VERSION.SDK_INT >= 33 && !activity.isDestroyed && !activity.isFinishing) {
                activity.setRecentsScreenshotEnabled(!showing)
            }
        }
    }

    @JavascriptInterface fun supported() = Build.VERSION.SDK_INT >= 34
    @JavascriptInterface fun status(): String = if (Build.VERSION.SDK_INT >= 34) LookService.status(owner) else "idle"
    @JavascriptInterface fun version(): String = if (Build.VERSION.SDK_INT >= 34) LookService.version(owner) else ""

    @Synchronized @JavascriptInterface fun take(): String {
        if (closed) return "{}"
        val result = JSONObject()
        image?.let { result.put("image", it); image = null }
        if (message.isNotBlank()) { result.put("error", message); message = "" }
        if (Build.VERSION.SDK_INT >= 34) {
            if (!result.has("image")) LookService.consume(owner)?.let { (frame, lease) ->
                result.put("image", frame).put("lease", lease)
                hideSelection()
                frameId++
                target = if (bubble == null && chat.shouldStartFloatOnExit()) LookPointer.target(activity, lease) else null
                if (target != null) result.put("frame", frameId.toString())
            }
            val failure = LookService.takeError(owner)
            if (!result.has("error") && failure.isNotBlank()) result.put("error", failure)
        }
        return result.toString()
    }

    @JavascriptInterface fun sample() {
        if (Build.VERSION.SDK_INT < 34) return
        if (bubble == null) { LookService.request(owner); return }
        val lease = version()
        activity.runOnUiThread {
            if (!LookService.valid(lease)) return@runOnUiThread
            bubble.captureBehind(lease) { restore ->
                if (LookService.valid(lease)) LookService.request(owner, restore) else restore()
            }
        }
    }

    @Synchronized @JavascriptInterface fun stop() {
        target = null
        hideSelection()
        ticket++
        open = false
        image = null
        pending = -1
        code = -1
        message = ""
        if (Build.VERSION.SDK_INT >= 34) LookService.end(owner)
    }

    @Synchronized
    @Suppress("DEPRECATION")
    @JavascriptInterface fun start() {
        if (closed || Build.VERSION.SDK_INT < 34 || status() != "idle") return
        ticket++
        image = null
        message = ""
        if (!LookService.canNotify(activity, create = true)) {
            message = "请先允许通知并开启「看这里 · 共享中」通知类别，再点共享。"
            if (activity.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
                android.content.pm.PackageManager.PERMISSION_GRANTED) {
                activity.runOnUiThread {
                    if (!activity.isFinishing && !activity.isDestroyed) runCatching {
                        activity.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 6494)
                    }
                }
            }
            return
        }
        val lease = LookService.begin(owner, bubble != null)
        if (lease == null) {
            message = "上一次共享正在结束，请稍后重试"
            return
        }
        pending = lease
        // A late result from a cancelled picker must not authorize its replacement.
        code = 60000 + (lease % 5000).toInt()
        activity.runOnUiThread {
            synchronized(this) {
                if (!closed && pending == lease) runCatching {
                    require(!activity.isFinishing && !activity.isDestroyed)
                    val manager = requireNotNull(activity.getSystemService(MediaProjectionManager::class.java))
                    val config = if (bubble != null) MediaProjectionConfig.createConfigForDefaultDisplay()
                        else MediaProjectionConfig.createConfigForUserChoice()
                    activity.startActivityForResult(manager.createScreenCaptureIntent(config), code)
                }.onFailure { stop(); message = "此系统无法选择共享范围，请改用选图" }
            }
        }
    }

    @Synchronized fun result(request: Int, result: Int, data: Intent?): Boolean {
        if (request != code || Build.VERSION.SDK_INT < 34) return false
        if (closed || pending < 0 || pending.toString() != LookService.version(owner)) return true
        if (result != Activity.RESULT_OK || data == null) { stop(); message = "已取消共享"; return true }
        runCatching {
            require(LookService.canNotify(activity))
            val start = Intent(activity, LookService::class.java)
                .setAction("start").putExtra("lease", pending).putExtra("grant", data)
            requireNotNull(activity.startForegroundService(start))
        }.onFailure { stop(); message = "共享未启动，请核对通知权限或改用选图" }
        pending = -1
        code = -1
        return true
    }

    // The consent picker itself pauses the activity. Keep only the pending consent alive.
    @Synchronized fun pause() {
        target = null
        pointer.clear()
        if (Build.VERSION.SDK_INT >= 34 && pending < 0 && LookService.status(owner) != "idle") {
            LookService.end(owner, "已离开共享窗口，请重新确认范围")
        }
    }

    @Synchronized fun close() {
        closed = true
        stop()
        worker.shutdownNow()
    }
}

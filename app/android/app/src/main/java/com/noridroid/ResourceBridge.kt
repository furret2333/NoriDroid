package com.noridroid

import android.content.Context
import android.graphics.BitmapFactory
import android.webkit.JavascriptInterface
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Reads public artifacts only. No chat/session token, free-form URL or filesystem path crosses this interface. */
internal class ResourceBridge(context: Context, private val view: WebView, private val cachePreset: () -> Unit) : AutoCloseable {
    private val worker = Executors.newSingleThreadExecutor()
    private val closer = Executors.newSingleThreadExecutor()
    private val store by lazy { ResourceStore(context) }
    private var running: Pair<String, ResourceTransfer>? = null
    private var closed = false

    init {
        worker.execute { runCatching { store.recoverPacks() } }
    }

    @Synchronized
    @JavascriptInterface
    fun request(token: String, action: String, id: String, mirror: Int, expectedDigest: String): Boolean {
        if (closed || running != null || !Regex("[A-Za-z0-9-]{1,64}").matches(token)) return false
        val call = ResourceTransfer()
        running = token to call
        worker.execute {
            val result = try {
                if (action == "cacheVoice") {
                    call.active()
                    cachePreset()
                    call.active()
                }
                val snapshot = store.perform(call, if (action == "cacheVoice") "status" else action, id, mirror, expectedDigest)
                JSONObject().put("ok", true).put("snapshot", snapshot)
            } catch (_: CancellationException) {
                JSONObject().put("ok", false).put("error", "已取消，保留原版。支持续传的文件下次会继续下载。")
            } catch (_: Exception) {
                val reason = when (action) {
                    "status" -> "无法读取资源目录，请检查本机空间和配置。"
                    "refresh" -> "无法更新目录，保留上次内容。请检查网络或目录配置。"
                    "rollback" -> "上一版本不可用，请检查是否正在下载或缺少文件。"
                    else -> "资源未通过安装检查。请更新目录，检查网络、可用空间和依赖，或尝试备用源。"
                }
                JSONObject().put("ok", false).put("error", reason)
            }
            val json = JSONObject.quote(result.put("token", token).toString())
                .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
            view.post {
                synchronized(this) {
                    if (!closed && running?.second === call) {
                        running = null
                        view.evaluateJavascript("window.__noriResourceResult && window.__noriResourceResult($json)", null)
                    }
                }
            }
        }
        return true
    }

    @Synchronized
    @JavascriptInterface
    fun cancel(token: String) {
        running?.takeIf { it.first == token }?.second?.cancel()?.let { connection ->
            closer.execute { connection.disconnect() }
        }
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        running?.let { cancel(it.first) }
        running = null
        closer.shutdown()
        worker.shutdownNow()
    }

    @JavascriptInterface
    fun sceneVersion(): String = store.sceneVersion()
}

internal class StudySceneHandler(private val files: File) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse {
        if (path == "study.webp") {
            val input = runCatching { File(files, "study-scene/study.webp").inputStream() }.getOrNull()
            if (input != null) return WebResourceResponse("image/webp", null, 200, "OK",
                mapOf("Cache-Control" to "no-store"), input)
        }
        return WebAssets.blockedResponse()
    }
}

private class ResourceStore(private val context: Context) {
    private val root = context.filesDir
    private val catalog by lazy {
        ResourceCatalog(JSONObject(context.assets.open("resources/registry.json").bufferedReader().use { it.readText() }))
    }
    private val prefs = context.getSharedPreferences("trusted_resource_catalog", Context.MODE_PRIVATE)
    @Suppress("DEPRECATION")
    private val clientCode = context.packageManager.getPackageInfo(context.packageName, 0).versionCode
    private val cacheKey get() = catalog.origins.firstOrNull().orEmpty()
    private val marker = ".nori-resource.json"

    fun sceneVersion(): String = metadata(File(root, "study-scene"))?.optString("sha256").orEmpty()

    private fun metadata(directory: File): JSONObject? {
        val file = File(directory, marker)
        if (!file.isFile || file.length() > 16384) return null
        return runCatching { JSONObject(file.readText()) }.getOrNull()
    }

    private fun target(kind: String, id: String): File = when (kind) {
        "model" -> ResourceFiles.child(File(root, "models"), id)
        "bgm", "sfx" -> File(root, kind)
        "scene" -> File(root, "study-scene")
        else -> error("unsupported")
    }
    private fun previous(kind: String, id: String) = ResourceFiles.child(File(root, "resource-backup/$kind"), id)

    fun recoverPacks() {
        for (kind in listOf("bgm", "sfx", "scene")) {
            val backup = previous(kind, kind)
            if (backup.exists() || File(backup.parentFile, "$kind.swap").exists()) {
                synchronized(ModelBridge.lockFor(kind)) {
                    ResourceFiles.recover(target(kind, kind), backup)
                }
            }
        }
    }

    private fun snapshot(entries: List<ResourceCatalog.Entry>): JSONObject {
        val local = JSONArray()
        fun inspect(kind: String, id: String) {
            val folder = target(kind, id)
            val backup = previous(kind, id)
            if (!folder.isDirectory || !ResourceFiles.installed(folder, kind)) return
            val info = metadata(folder)
            val prior = metadata(backup)
            local.put(JSONObject().put("id", id).put("kind", kind)
                .put("version", info?.optString("version") ?: "旧版")
                .put("sha256", info?.optString("sha256").orEmpty())
                .put("previous", if (ResourceFiles.installed(backup, kind)) prior?.optString("version") ?: "旧版" else ""))
        }
        File(root, "models").listFiles()?.filter { it.isDirectory && ResourceFiles.validId(it.name) }
            ?.forEach { inspect("model", it.name) }
        for (kind in listOf("bgm", "sfx", "scene")) inspect(kind, kind)
        return JSONObject().put("origins", JSONArray(catalog.origins)).put("items", JSONArray(entries.map { it.metadata() }))
            .put("installed", local).put("client", clientCode).put("updated", prefs.getLong("time:$cacheKey", 0))
            .put("voice", File(root, "preset-voice.wav").let { it.isFile && it.length() > 100 * 1024 })
    }

    private fun refresh(call: ResourceTransfer): List<ResourceCatalog.Entry> {
        val response = call.catalog(catalog.origins.first(), prefs.getString("etag:$cacheKey", "").orEmpty())
        val raw = response?.first ?: prefs.getString("body:$cacheKey", null) ?: error("no cache")
        val entries = catalog.parse(raw)
        call.active()
        val editor = prefs.edit().putLong("time:$cacheKey", System.currentTimeMillis())
        if (response != null) editor.putString("body:$cacheKey", raw).putString("etag:$cacheKey", response.second)
        require(editor.commit())
        return entries
    }

    fun perform(call: ResourceTransfer, action: String, id: String, mirror: Int, digest: String): JSONObject {
        val entries = if (action == "refresh" || action == "install") refresh(call)
            else prefs.getString("body:$cacheKey", null)?.let(catalog::parse).orEmpty()
        if (action == "status" || action == "refresh") return snapshot(entries)
        require(action == "install" || action == "rollback")
        val entry = entries.single { it.id == id }
        require(entry.kind in setOf("bgm","sfx","model","scene"))
        val audioLock: AtomicBoolean? = when (entry.kind) {
            "bgm" -> ChatBridge.BGM_DOWNLOADING
            "sfx" -> ChatBridge.SFX_DOWNLOADING
            else -> null
        }
        require(audioLock == null || audioLock.compareAndSet(false, true))
        try {
            synchronized(ModelBridge.lockFor(entry.id)) {
                val folder = target(entry.kind, id)
                val backup = previous(entry.kind, id)
                ResourceFiles.recover(folder, backup)
                call.active()
                if (action == "rollback") {
                    require(ResourceFiles.installed(backup, entry.kind) && folder.isDirectory)
                    val old = metadata(backup)
                    require(entry.status != "withdrawn" || old?.optString("version") != entry.version)
                    ResourceFiles.publish(backup, folder, backup)
                } else {
                    require(entry.status == "available" && entry.minimum <= clientCode && digest == entry.digest)
                    require(entry.dependencies.all { key ->
                        val dep = entries.singleOrNull { it.id == key } ?: return@all false
                        dep.status == "available" && metadata(target(dep.kind, dep.id))?.optString("sha256") == dep.digest
                    })
                    install(call, entry, folder, backup, catalog.origins[mirror])
                }
            }
        } finally { audioLock?.set(false) }
        return snapshot(entries)
    }

    private fun install(call: ResourceTransfer, entry: ResourceCatalog.Entry, folder: File, backup: File, origin: String) {
        val temp = File(context.cacheDir, "resource-${entry.id}")
        require(temp.isDirectory || temp.mkdirs())
        val partial = File(temp, entry.digest + ".part")
        temp.listFiles()?.filterNot { it.name.startsWith(entry.digest) }?.forEach { it.delete() }
        call.download(origin, entry, partial)
        val stage = File(root, "resource-stage/${entry.id}")
        try {
            require(!stage.exists() || stage.deleteRecursively())
            if (entry.kind == "scene") {
                val probe = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(partial.path, probe)
                require(probe.outMimeType == "image/webp" && probe.outWidth in 1280..3840 &&
                    probe.outWidth * 9 == probe.outHeight * 16)
                require(stage.mkdirs())
                partial.copyTo(File(stage, "study.webp"))
            } else ResourceFiles.unpack(partial, stage, entry.kind, call::active)
            File(stage, marker).writeText(entry.metadata().toString())
            call.active()
            ResourceFiles.publish(stage, folder, backup)
        } finally {
            partial.delete()
            stage.deleteRecursively()
        }
    }
}

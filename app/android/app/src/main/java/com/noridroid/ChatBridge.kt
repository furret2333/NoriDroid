package com.noridroid

import android.app.Activity
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.ClipData
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Log
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import androidx.core.content.FileProvider
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.ZipInputStream
import android.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties


class ChatBridge(private val appContext: Context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private val ioExecutor: ExecutorService = Executors.newCachedThreadPool()
    private val securePrefs by lazy {
        appContext.getSharedPreferences("secure_settings", Context.MODE_PRIVATE)
    }
    private val chatConnection = java.util.concurrent.atomic.AtomicReference<HttpURLConnection?>(null)

    private val cr get() = appContext.contentResolver

    /** Every WebView publishes through the same process-wide file lock and public replicas. */
    private val memoryCoordinator by lazy {
        MemoryStoreCoordinator(
            read = { name ->
                val state = readFileStateUnlocked(name)
                state.optString("status") to state.optString("content")
            },
            write = { name, content -> writeFileUnlocked(name, content, durable = true) },
        )
    }

    fun attach(v: WebView) { webView = v; PomodoroEngine.ensure(appContext); PomodoroEngine.attach(v) }

    // ---- 番茄钟 (计时本体在 PomodoroEngine; 同步返回状态 JSON) ----

    @android.webkit.JavascriptInterface
    fun pomoStart(focusMin: Int, breakMin: Int, autoBreak: Boolean): String =
        PomodoroEngine.start(appContext, focusMin, breakMin, autoBreak)

    @android.webkit.JavascriptInterface
    fun pomoStartCountUp(): String = PomodoroEngine.startCountUp(appContext)

    @android.webkit.JavascriptInterface
    fun pomoStartPlan(options: String): String = pomoResult { PomodoroEngine.startPlan(appContext, JSONObject(options)) }

    @android.webkit.JavascriptInterface
    fun pomoStudyAction(action: String, sessionId: String, revision: Long): String =
        pomoResult { PomodoroEngine.studyAction(appContext, action, sessionId, revision) }

    @android.webkit.JavascriptInterface
    fun pomoStartFree(goal: String): String = pomoResult { PomodoroEngine.startCountUp(appContext, goal) }

    private fun pomoResult(block: () -> String): String = runCatching { block() }
        .getOrElse { JSONObject().put("ok", false).put("message", it.message ?: "操作失败，请重试").toString() }

    @android.webkit.JavascriptInterface
    fun pomoDashboard(): String = pomoResult {
        val seed = readFile("pomo.json")
        val old = File(legacyDir(), "pomo.json")
        val canInspect = if (Build.VERSION.SDK_INT >= 30) hasAllFilesAccess() else isStorageReady()
        val view = PomodoroEngine.dashboard(appContext, seed, canInspect && (!old.exists() || old.length() == 0L))
        val raw = view.getJSONObject("stats").toString()
        val imported = view.getJSONObject("stats").optBoolean("legacyImported")
        val result = if (!imported) "等待存储访问权限" else if (raw == seed) "ok" else writeFile("pomo.json", raw)
        val prefs = appContext.getSharedPreferences("pomo_sync", Context.MODE_PRIVATE)
        if (result == "ok" && (raw != seed || prefs.getLong("at", 0) == 0L)) prefs.edit().putLong("at", System.currentTimeMillis()).apply()
        view.put("syncStatus", if (result == "ok") "ok" else "pending").put("syncMessage", if(result == "ok") "" else result)
            .put("syncedAt", prefs.getLong("at", 0)).toString()
    }

    @android.webkit.JavascriptInterface
    fun pomoReminderSettings(kind: String) { mainHandler.post { runCatching { PomodoroEngine.openReminderSettings(appContext, kind) } } }

    @android.webkit.JavascriptInterface
    fun pomoResolveReboot(include: Boolean): String = pomoResult { PomodoroEngine.resolveReboot(appContext, include) }

    @android.webkit.JavascriptInterface
    fun pomoOpenedFromNotification(): Boolean = (appContext as? Activity)?.intent?.let {
        val open = it.getBooleanExtra("nori_pomo", false)
        it.removeExtra("nori_pomo")
        open
    } ?: false

    @android.webkit.JavascriptInterface
    fun pomoRestoreBackup(content: String): String = pomoResult {
        require(content.length <= 10_000_000) { "备份超过 10MB" }
        // 公共恢复前副本同样要求写成功；失败不替换任何记录。
        require(JSONObject(PomodoroEngine.state(appContext)).getString("phase") == "idle") { "请先结束计时" }
        val old = syncPomoStats()
        require(old.isNotBlank()) { "当前账本无法读取，暂不能恢复" }
        val backup = JSONObject().put("kind", "nori-pomodoro").put("version", 1)
            .put("exportedAt", System.currentTimeMillis()).put("stats", JSONObject(old))
        require(writeFile("pomo-before-restore.json", backup.toString()) == "ok") { "恢复前副本保存失败，请检查存储权限" }
        PomodoroEngine.restore(appContext, content)
        pomoDashboard()
    }

    @android.webkit.JavascriptInterface
    fun pickPomoBackup() {
        mainHandler.post {
            runCatching {
                val act = appContext as? Activity ?: error("请在主界面恢复记录")
                act.startActivityForResult(Intent(Intent.ACTION_GET_CONTENT).setType("*/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain", "application/octet-stream"))
                    .addCategory(Intent.CATEGORY_OPENABLE), REQ_PICK_POMO)
            }.onFailure { postToJs("__noriPomoPickedRes", JSONObject().put("ok", false).put("message", it.message).toString()) }
        }
    }

    private fun handlePomoPickResult(resultCode: Int, data: Intent?) {
        if (resultCode != Activity.RESULT_OK || data?.data == null) {
            postToJs("__noriPomoPickedRes", JSONObject().put("ok", false).put("cancelled", true).toString()); return
        }
        ioExecutor.execute {
            val result = runCatching {
                val bytes = ByteArrayOutputStream()
                cr.openInputStream(data.data!!)?.use { input ->
                    val chunk = ByteArray(16384)
                    while (true) {
                        val n = input.read(chunk); if (n < 0) break
                        require(bytes.size() + n <= 10_000_000) { "备份超过 10MB" }
                        bytes.write(chunk, 0, n)
                    }
                } ?: error("无法读取备份")
                val raw = Charsets.UTF_8.newDecoder().onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                    .decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString().removePrefix("\uFEFF")
                val envelope = JSONObject(raw)
                require(envelope.optString("kind") == "nori-pomodoro" && envelope.optInt("version") == 1) { "请选择番茄钟 JSON 备份" }
                PomodoroLedger.validate(envelope.getJSONObject("stats"))
                JSONObject().put("ok", true).put("content", raw)
            }.getOrElse { JSONObject().put("ok", false).put("message", it.message ?: "备份读取失败") }
            postToJs("__noriPomoPickedRes", result.toString())
        }
    }

    @android.webkit.JavascriptInterface
    fun pomoPause(): String = PomodoroEngine.pause(appContext)

    @android.webkit.JavascriptInterface
    fun pomoResume(): String = PomodoroEngine.resume(appContext)

    /** 放弃/结束: 返回带 endedPhase + elapsedMs 的状态 */
    @android.webkit.JavascriptInterface
    fun pomoStop(): String = PomodoroEngine.stop(appContext)

    @android.webkit.JavascriptInterface
    fun pomoStopSession(session: String): String = pomoResult { PomodoroEngine.stop(appContext, session) }

    @android.webkit.JavascriptInterface
    fun pomoState(): String = PomodoroEngine.state(appContext)

    /** 原生权威统计 + 公共目录兼容副本；后台完成不再依赖 WebView 回调落盘。 */
    @android.webkit.JavascriptInterface
    fun pomoStats(): String = syncPomoStats()

    @android.webkit.JavascriptInterface
    fun pomoMarkCelebrated(key: String): String = syncPomoStats(key)

    private fun syncPomoStats(key: String? = null): String = runCatching {
        val seed = readFile("pomo.json")
        val oldFile = File(legacyDir(), "pomo.json")
        val canInspect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) hasAllFilesAccess() else isStorageReady()
        val absent = canInspect && (!oldFile.exists() || oldFile.length() == 0L)
        val raw = PomodoroEngine.stats(appContext, seed, key, absent)
        // 权限尚未授予时，空读取不能证明旧文件不存在；避免把公共旧副本覆盖成新空表。
        if (JSONObject(raw).optBoolean("legacyImported")) writeFile("pomo.json", raw)
        raw
    }.getOrElse { JSONObject().put("ok", false).put("message", it.message ?: "统计读取失败").toString() }

    @android.webkit.JavascriptInterface
    fun pomoSetNotify(enabled: Boolean) = PomodoroEngine.setNotify(appContext, enabled)

    /** 完成通知需要 POST_NOTIFICATIONS(API33+): 从主界面发起时顺带请求一次 */
    @android.webkit.JavascriptInterface
    fun pomoRequestNotify() {
        mainHandler.post {
            runCatching {
                val act = appContext as? android.app.Activity ?: return@post
                if (Build.VERSION.SDK_INT >= 33 &&
                    act.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    act.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1002)
                }
            }
        }
    }

    @android.webkit.JavascriptInterface
    fun isStorageReady(): Boolean {
        
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return true
        return appContext.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
    }

    
    @android.webkit.JavascriptInterface
    fun requestStoragePermission() {
        mainHandler.post {
            if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
                (appContext as? Activity)?.requestPermissions(
                    arrayOf(
                        android.Manifest.permission.WRITE_EXTERNAL_STORAGE,
                        android.Manifest.permission.READ_EXTERNAL_STORAGE
                    ),
                    1001
                )
            }
        }
    }

    
    @android.webkit.JavascriptInterface
    fun getStorageDir(): String = "Download/NoriDroid"

    

    /** 本应用在公共下载目录下的子目录 (媒体库里 RELATIVE_PATH 带结尾斜杠) */
    private fun ownRelativePath(): String = "${Environment.DIRECTORY_DOWNLOADS}/NoriDroid"

    private fun isOwnPath(rp: String?): Boolean =
        rp != null && rp.trimEnd('/').equals(ownRelativePath(), ignoreCase = true)

    /* ---------------- 「所有文件访问权限」(MANAGE_EXTERNAL_STORAGE) ----------------
     * ## 为什么必须靠它 (2026-09-26 实机自检的结论, 不是推测)
     * 用户截图里的自检输出:
     *   chat.json   磁盘上存在: 是(5436 字节)  可直读: 否  MediaStore 可见: 否
     *   memory.json 磁盘上存在: 是(2512 字节)  可直读: 否  MediaStore 可见: 否
     *   目录 /storage/emulated/11/Download/NoriDroid 存在=true 可读=true  目录内容: []
     * 即: **文件还在, 但 MediaStore 看不到 (行不属于本应用) + File 直读被分区存储挡住**。
     * Android 11+ 起 `/sdcard/Download` 下"别的应用写的文件"对本应用既不可见也不可读,
     * 光靠 READ_EXTERNAL_STORAGE / READ_MEDIA_* 都拿不到 (那些只覆盖媒体类型)。
     * 非 root 机器上唯一真正能读到它们的办法就是 MANAGE_EXTERNAL_STORAGE。
     * (对个人自用 App 完全可行; 上架商店会被拒, 但这个项目不上架。)
     */
    private fun hasAllFilesAccess(): Boolean = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Environment.isExternalStorageManager()
        else false
    }.getOrDefault(false)

    private fun useDirectFile(): Boolean = hasAllFilesAccess() ||
        (Build.VERSION.SDK_INT == Build.VERSION_CODES.Q && Environment.isExternalStorageLegacy() && isStorageReady())

    /** 是否已获得「所有文件访问权限」(前端用来显示状态/决定要不要引导去授权) */
    @android.webkit.JavascriptInterface
    fun hasAllFilesAccessJs(): Boolean = hasAllFilesAccess()

    /** 跳到系统的「所有文件访问权限」设置页 (授予后返回本应用即可生效) */
    @android.webkit.JavascriptInterface
    fun requestAllFilesAccess() {
        mainHandler.post {
            runCatching {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return@runCatching
                val it = android.content.Intent(
                    android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    android.net.Uri.parse("package:${appContext.packageName}")
                ).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                appContext.startActivity(it)
            }.onFailure {
                // 个别 ROM 没有带包名的那个 Action → 退回"所有文件访问"总列表
                runCatching {
                    appContext.startActivity(
                        android.content.Intent(android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                    )
                }
            }
        }
    }

    /** 用 File 直读/直写公共目录 (仅在拿到「所有文件访问权限」后调用; 见 useDirectFile) */
    private fun readFileDirect(n: String): String = runCatching {
        val f = File(legacyDir(), n)
        if (f.isFile) f.readText() else ""
    }.getOrDefault("")

    private fun writeFileDirect(n: String, content: String): String = runCatching {
        val dir = legacyDir()
        if (!dir.isDirectory) dir.mkdirs()
        // Same-directory replace keeps the previous file until the replacement is ready.
        val tmp = File(dir, "$n.tmp")
        java.io.FileOutputStream(tmp).use { stream ->
            stream.write(content.toByteArray(Charsets.UTF_8))
            stream.fd.sync()
        }
        val dst = File(dir, n)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            runCatching {
                Files.move(
                    tmp.toPath(), dst.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            }.getOrElse {
                runCatching {
                    Files.move(tmp.toPath(), dst.toPath(), StandardCopyOption.REPLACE_EXISTING)
                }.getOrElse {
                    if (!tmp.renameTo(dst)) tmp.copyTo(dst, overwrite = true).also { tmp.delete() }
                }
            }
        } else if (!tmp.renameTo(dst)) {
            tmp.copyTo(dst, overwrite = true)
            tmp.delete()
        }
        "ok"
    }.getOrElse { "err:${it.message}" }

    /** 公共下载目录的**真实路径** (直读用; 与 ownRelativePath 指向同一处, 只是 File 形式) */
    @Suppress("DEPRECATION")
    private fun publicDownloadsDir(): File =
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)

    /*
     * ---------- 下面这段是"为什么会读不到"的完整记录, 改动前请先读 ----------
     *
     * 数据是用 MediaStore 写进 `Download/NoriDroid/` 的, 而 MediaStore 是**按所有者隔离**的:
     * `query` 只能看到**本应用**写入的行。卸载 / 清除数据 / 换签名重装之后, 磁盘上的文件还在
     * (文件管理器里看得见), 但那些行已不属于当前应用:
     *   · Android 10+ 卸载时通常已把应用自己写入共享存储的文件**一起删掉**;
     *   · 若是用别的包名 (如旧版 DeepER) 或旧签名写的, 行属于**另一个应用**, 本应用查不到;
     *   · 就算是同一包名, 重装后也不再看得到旧实例的行。
     * 结果就是 `findOwnFileUri()` 返回 null → `readFile` 返回空串 → 界面表现为"内容全没了"。
     * (`isStorageReady()` 在 API29+ 恒为 true, 所以界面**不会**提示权限问题, 只会静默读到空。)
     *
     * **实机自检结论 (2026-09-26, 用户 Android 16 截图)**: 光是"MediaStore → File 兜底"**不够** ——
     *   chat.json   磁盘上存在: 是(5436 字节)  可直读: 否  MediaStore 可见: 否
     *   memory.json 磁盘上存在: 是(2512 字节)  可直读: 否  MediaStore 可见: 否
     *   目录 /storage/emulated/11/Download/NoriDroid 存在=true 可读=true  目录内容: []
     * 即两条路都堵死。Android 11+ 对 `/sdcard/Download` 下"别的应用写的文件"既不给 MediaStore 行,
     * 也不给直接 File 读 —— READ_EXTERNAL_STORAGE / READ_MEDIA_* 都覆盖不到非媒体文件。
     *
     * ⇒ 所以最终方案是申请 **MANAGE_EXTERNAL_STORAGE**(所有文件访问权限), 拿到后 read/write
     *   全部走 [readFileDirect] / [writeFileDirect] **直接文件路径**, 绕开 MediaStore 的所有者隔离。
     *   官方文档确认该权限在 Android 16 仍然有效, 且明确授予 direct file path 读写能力
     *   (https://developer.android.com/training/data-storage/manage-all-files, 页面 2026-09-16 更新)。
     *   MediaStore 那条路保留为"没授权时"的退路。
     */

    /**
     * 把"磁盘上有、MediaStore 里没有(或不是本应用的)"文件登记进 Downloads 集合, 返回其 uri。
     * 拿不到就返回 null —— 调用方据此退回"普通新建", 行为与改动前一致, 不会更糟。
     *
     * 为什么要登记而不是以后一直直读: 后续的"原地覆盖写入"要靠 MediaStore 的 uri
     * (`openOutputStream(..., "wt")`); 只读不登记的话每次保存都会新 insert 出一个副本。
     */
    private fun importIntoMediaStore(n: String, text: String, modifiedMs: Long): Uri? = runCatching {
        val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val cv = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, n)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream")
            put(MediaStore.MediaColumns.RELATIVE_PATH, ownRelativePath())
            if (modifiedMs > 0) put(MediaStore.MediaColumns.DATE_MODIFIED, modifiedMs / 1000)
        }
        val uri = cr.insert(collection, cv) ?: return null
        cr.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) } ?: return null
        uri
    }.getOrNull()

    /**
     * 在**本应用自己的目录里**按确切文件名定位那一行; 找不到返回 null。
     *
     * 为什么必须带目录判断 (2026-09-22 实机踩坑):
     *   原实现只按 DISPLAY_NAME 全盘查 + DATE_ADDED DESC 取第一条, 于是会命中**其它目录**
     *   甚至别的应用留下的同名文件; 而 writeFile 拿到它之后无条件 delete ——
     *     · 删到非本应用的行 → SecurityException, 被 runCatching 吞成 "err:" → 界面显示"保存失败"
     *     · 删不掉又照常 insert → MediaStore 自动改名成 `xxx (1).json`, 应用永远读不到,
     *       实测真机上 `Download/NoriDroid/` 已堆积一堆这种垃圾副本
     *   所以定位必须限定 RELATIVE_PATH, 且不再"删了重建"(见 writeFile)。
     */
    private fun findOwnFileUri(name: String): Uri? {
        val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val sel = "${MediaStore.MediaColumns.DISPLAY_NAME}=?"
        val proj = arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.RELATIVE_PATH)
        val cur = cr.query(collection, proj, sel, arrayOf(name), "${MediaStore.MediaColumns.DATE_ADDED} DESC")
        cur.use { c ->
            if (c == null) return null
            val idIdx = c.getColumnIndex(MediaStore.MediaColumns._ID)
            val rpIdx = c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH)
            while (c.moveToNext()) {
                val rp = if (rpIdx >= 0) c.getString(rpIdx) else null
                if (isOwnPath(rp)) return ContentUris.withAppendedId(collection, c.getLong(idIdx))
            }
        }
        return null
    }

    /** API keys live in the app-private Keystore-backed preferences, never in Downloads. */
    private fun settingsSecretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    private fun encryptSetting(value: String): String {
        if (value.isEmpty()) return ""
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, settingsSecretKey())
        val iv = cipher.iv
        val body = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(iv + body, Base64.NO_WRAP)
    }

    private fun decryptSetting(encoded: String): String = runCatching {
        val packed = Base64.decode(encoded, Base64.NO_WRAP)
        if (packed.size <= 12) return@runCatching ""
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, settingsSecretKey(), GCMParameterSpec(128, packed.copyOfRange(0, 12)))
        String(cipher.doFinal(packed.copyOfRange(12, packed.size)), Charsets.UTF_8)
    }.getOrDefault("")

    private fun storeSettingsSecrets(obj: JSONObject) {
        val editor = securePrefs.edit()
        for (key in SENSITIVE_SETTINGS) {
            if (!obj.has(key)) continue
            val value = obj.opt(key).takeUnless { it == JSONObject.NULL }?.toString().orEmpty()
            if (value.isBlank()) editor.remove(key) else editor.putString(key, encryptSetting(value))
            obj.remove(key)
        }
        editor.apply()
    }

    private fun secureSettingsForWrite(content: String): String {
        val obj = JSONObject(content)
        storeSettingsSecrets(obj)
        return obj.toString()
    }

    private fun secureSettingsForRead(content: String): String {
        if (content.isBlank()) return content
        return runCatching {
            val obj = JSONObject(content)
            val hadSecrets = SENSITIVE_SETTINGS.any { obj.has(it) }
            if (hadSecrets) {
                // Migrate settings written by v1, then remove the public copy.
                storeSettingsSecrets(obj)
                writeFile(SETTINGS_FILE, obj.toString())
            }
            for (key in SENSITIVE_SETTINGS) {
                val encrypted = securePrefs.getString(key, null)
                val value = encrypted?.let(::decryptSetting).orEmpty()
                if (value.isNotEmpty()) obj.put(key, value)
            }
            obj.toString()
        }.getOrElse {
            // Never fall back to returning a public copy of a key when Keystore access fails.
            runCatching {
                JSONObject(content).apply { SENSITIVE_SETTINGS.forEach { remove(it) } }.toString()
            }.getOrDefault("")
        }
    }

    @android.webkit.JavascriptInterface
    fun readFile(name: String): String = synchronized(FILE_LOCK) {
        if (safeName(name) == MemoryStoreCoordinator.PRIMARY) memoryCoordinator.readState().optString("content")
        else readFileUnlocked(name)
    }

    /** 记忆主库必须区分“确实不存在”和“暂时读不到”，否则空缓存会覆盖旧资料。 */
    @android.webkit.JavascriptInterface
    fun readFileState(name: String): String = synchronized(FILE_LOCK) {
        if (safeName(name) == MemoryStoreCoordinator.PRIMARY) memoryCoordinator.readState().toString()
        else readFileStateUnlocked(name).toString()
    }

    @android.webkit.JavascriptInterface
    fun readMemoryStore(): String = synchronized(FILE_LOCK) { memoryCoordinator.readState().toString() }

    @android.webkit.JavascriptInterface
    fun memoryDispatchToken(): String = synchronized(FILE_LOCK) { memoryCoordinator.dispatchToken() }

    private fun profileInChatEnabled(): Boolean = runCatching {
        JSONObject(readFileUnlocked(SETTINGS_FILE)).opt("memoryProfileInChat") == true
    }.getOrDefault(false)

    @android.webkit.JavascriptInterface
    fun memoryProfileDispatchToken(): String = synchronized(FILE_LOCK) {
        if (!profileInChatEnabled()) ""
        else memoryCoordinator.dispatchToken().takeIf { it.isNotEmpty() }?.let { "profile:$it" }.orEmpty()
    }

    private fun requireCurrentMemorySnapshot(expected: String?) {
        if (expected == null) return
        synchronized(FILE_LOCK) {
            val profile = expected.startsWith("profile:")
            if (profile && !profileInChatEnabled()) throw java.io.IOException("聊天画像已关闭，请重试")
            if (memoryCoordinator.canDispatch(expected.removePrefix("profile:"))) return
            throw java.io.IOException("记忆在等待发送时发生变化，请重试")
        }
    }

    @android.webkit.JavascriptInterface
    fun commitMemoryStore(expected: String, content: String): String = synchronized(FILE_LOCK) {
        memoryCoordinator.commit(expected, content)
    }

    private fun readFileStateUnlocked(name: String): JSONObject {
        val n = safeName(name)
        return runCatching {
            if (useDirectFile() || (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && isStorageReady())) {
                val dir = legacyDir()
                if (dir.exists() && !dir.canRead()) error("公共目录不可读")
                val f = File(dir, n)
                if (!f.exists()) return@runCatching JSONObject().put("status", "missing").put("content", "")
                if (!f.isFile || !f.canRead()) error("记忆文件不可读")
                JSONObject().put("status", "ok").put("content", f.readText(Charsets.UTF_8))
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val uri = findOwnFileUri(n)
                val text = if (uri != null) cr.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) }
                    ?: error("记忆文件读取失败") else {
                    val f = File(legacyDir(), n)
                    if (f.isFile && f.canRead()) f.readText(Charsets.UTF_8)
                    else error("需要公共目录读取权限，无法确认旧记忆是否存在")
                }
                JSONObject().put("status", "ok").put("content", text)
            } else error("需要存储权限")
        }.getOrElse { JSONObject().put("status", "error").put("message", it.message ?: "文件读取失败") }
    }

    private fun readFileUnlocked(name: String): String {
        val n = safeName(name)
        val raw = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // ⓪ 拿到「所有文件访问权限」→ 直接读文件路径。
                //    这条路绕开 MediaStore 的所有者隔离, 是**卸载重装后把旧数据读回来**的唯一办法
                //    (实机自检: 文件在磁盘上, 但 MediaStore 看不到、无权限时也读不到)。
                if (useDirectFile()) {
                    val viaFile = readFileDirect(n)
                    if (viaFile.isNotEmpty()) return@runCatching viaFile
                }
                // ① 正常路径: 本应用自己的 MediaStore 行
                val uri = findOwnFileUri(n)
                if (uri != null) {
                    val txt = cr.openInputStream(uri)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                    if (txt.isNotEmpty()) return@runCatching txt
                }
                // ② 兜底: MediaStore 看不到 (卸载重装/别的包名写过/被系统清掉了行) 时直读公共目录
                //    (无「所有文件访问权限」时这一步通常会被系统挡回空串 —— 自检里会如实显示)
                val viaFile = readFileDirect(n)
                if (viaFile.isNotEmpty()) {
                    // 顺手登记回 MediaStore, 之后读写都走正常路径 (失败也不影响本次读取)
                    importIntoMediaStore(n, viaFile, File(legacyDir(), n).lastModified())
                }
                viaFile
            } else {
                val f = File(legacyDir(), n)
                if (f.isFile) f.readText() else ""
            }
        }.getOrElse { "" }
        return if (n == SETTINGS_FILE) secureSettingsForRead(raw) else raw
    }

    /** 原生标记一旦存在即为准；只有旧安装尚无标记时才回退到设置文件。 */
    fun shouldStartFloatOnExit(): Boolean {
        return runCatching {
            val prefs = appContext.getSharedPreferences("float_enabled_prefs", Context.MODE_PRIVATE)
            val enabled = if (prefs.contains("float_enabled")) prefs.getBoolean("float_enabled", false)
            else runCatching {
                val raw = readFile("settings.json")
                if (raw.isBlank()) false
                else JSONObject(raw).optBoolean("floatEnabled", false)
            }.getOrDefault(false)
            enabled &&
                android.provider.Settings.canDrawOverlays(appContext)
        }.getOrDefault(false)
    }

    @android.webkit.JavascriptInterface
    fun writeFile(name: String, content: String): String = synchronized(FILE_LOCK) {
        if (MemoryStoreCoordinator.manages(safeName(name))) "err:casRequired"
        else writeFileUnlocked(name, content)
    }

    /** 两个 WebView 共享同一锁；校验和替换必须处在同一临界区。 */
    @android.webkit.JavascriptInterface
    fun restoreDisplay(expected: String, patch: String): String = synchronized(FILE_LOCK) {
        val fields = setOf("bubbleScale", "bubbleWidth", "renderScale", "l2dFps", "uiFont",
            "backgroundMode", "deepseaQuality", "ttsVolume", "bgmVolume", "sfxVolume",
            "floatBubbleW", "floatRenderScale", "lookSens", "lookFlipX", "lookFlipY")
        runCatching {
            val state = readFileStateUnlocked(SETTINGS_FILE)
            if (state.optString("status") == "error") return@synchronized "err:read"
            val raw = state.optString("content")
            val current = JSONObject(raw.ifBlank { "{}" })
            val old = JSONObject(expected)
            val added = JSONObject(patch)
            val changed = fields.any {
                val a = current.opt(it)
                val b = old.opt(it)
                if (a is Number && b is Number) a.toDouble() != b.toDouble() else a != b
            }
            if (changed) return@synchronized "conflict"
            for (field in fields) {
                val value = added.opt(field)
                if (value is String || value is Boolean || value is Number) current.put(field, value)
                else current.remove(field)
            }
            writeFileUnlocked(SETTINGS_FILE, current.toString(), durable = true)
        }.getOrDefault("err:settings")
    }

    @android.webkit.JavascriptInterface
    fun writeFileIfUnchanged(name: String, expected: String, content: String): String = synchronized(FILE_LOCK) {
        if (name == MemoryStoreCoordinator.PRIMARY) return@synchronized memoryCoordinator.commit(expected, content)
        ConditionalFileWrite.run(name, expected, content, read = {
            val state = readFileStateUnlocked(name)
            state.optString("status") to state.optString("content")
        }, write = { writeFileUnlocked(name, it, durable = true) })
    }

    private fun writeFileUnlocked(name: String, content: String, durable: Boolean = false): String {
        val n = safeName(name)
        return runCatching {
            val storedContent = if (n == SETTINGS_FILE) secureSettingsForWrite(content) else content
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val bytes = storedContent.toByteArray(Charsets.UTF_8)
                // ⓪ 拿到「所有文件访问权限」→ 直接写文件路径 (临时文件 + 改名, 防半截 JSON)。
                //    读也走直读 (见 readFile), 两边同一份文件, 不会再出现"MediaStore 与磁盘两份副本"。
                if (useDirectFile()) return writeFileDirect(n, storedContent)
                // 1) 本应用目录里已有同名文件 → **原地覆盖**
                //    不再"删了重建": 那既可能误删别人的同名行(抛 SecurityException → 表现为"保存失败"),
                //    也会在删不掉时 insert 出 `xxx (1).json` 这种应用永远读不到的垃圾副本。
                val existing = findOwnFileUri(n)
                if (existing != null) {
                    writeMediaStoreBytes(existing, bytes, durable)
                    return "ok"
                }
                // 2) MediaStore 里没有, 但**磁盘上有** (卸载重装 / 别的包名写过 / 行被系统清掉):
                //    先把磁盘内容登记进来, 再原地覆盖 —— 否则会 insert 出 `xxx (1).json`,
                //    从此"每次保存都是新文件, 但读的永远是旧的那行", 与本次用户反馈同源。
                val onDisk = File(legacyDir(), n)
                if (onDisk.isFile && onDisk.canRead()) {
                    val prior = runCatching { onDisk.readText() }.getOrDefault("")
                    val adopted = importIntoMediaStore(n, prior, onDisk.lastModified())
                    if (adopted != null) {
                        writeMediaStoreBytes(adopted, bytes, durable)
                        return "ok"
                    }
                }
                // 3) 都没有 → 新建
                val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                val cv = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, n)
                    put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream")
                    put(MediaStore.MediaColumns.RELATIVE_PATH, ownRelativePath())
                }
                val uri = cr.insert(collection, cv) ?: return "err:insert"
                // 若这个名字已被"本应用看不见的行"占用, MediaStore 会**悄悄改名**成 `xxx (1).json`.
                // 那等于写了个本应用永远读不到的文件, 必须发现并如实报出来 (而不是假装成功)。
                val actual = runCatching {
                    cr.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                        if (c.moveToFirst()) c.getString(0) else null
                    }
                }.getOrNull()
                if (actual != null && actual != n) {
                    val fix = ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, n) }
                    val renamed = runCatching { cr.update(uri, fix, null, null) > 0 }.getOrDefault(false)
                    if (!renamed) return "err:nameTaken:$actual"
                }
                writeMediaStoreBytes(uri, bytes, durable)
                "ok"
            } else {
                if (!isStorageReady()) return "err:perm"
                val dir = legacyDir(); dir.mkdirs()
                writeFileDirect(n, storedContent)
            }
        }.getOrElse { "err:${it.message}" }
    }

    private fun writeMediaStoreBytes(uri: Uri, bytes: ByteArray, durable: Boolean) {
        if (durable) {
            val descriptor = cr.openFileDescriptor(uri, "rwt") ?: error("无法打开记忆文件")
            android.os.ParcelFileDescriptor.AutoCloseOutputStream(descriptor).use { stream ->
                stream.write(bytes)
                stream.flush()
                descriptor.fileDescriptor.sync()
            }
        } else cr.openOutputStream(uri, "wt")?.use { it.write(bytes) } ?: error("无法打开文件")
    }

    @android.webkit.JavascriptInterface
    fun appendMemory(text: String): String {
        val cur = readFile(MEMORY_FILE).trim()
        return writeFile(MEMORY_FILE, (if (cur.isEmpty()) "" else "$cur\n") + text.trim())
    }

    @android.webkit.JavascriptInterface
    fun readMemory(): String = readFile(MEMORY_FILE)

    /**
     * **直读可行性探针** (实机自查用, 只读不写): 告诉我"公共目录里的文件到底能不能被读到、为什么"。
     *
     * 为什么需要它: 兜底直读依赖"应用能直接 File 读 Download/NoriDroid/", 这一点在不同
     * Android 版本/厂商 ROM 上并不一致 (Android 11+ 起对 Download 集合有额外限制)。
     * 本机没有真机/模拟器, 只能把结论交给设备——**不做假设**。
     *
     * @return JSON: 该文件在 MediaStore 是否可见 / 磁盘上是否存在 / 是否能读 / 读到多少字节 /
     *         目录是否可列举 / 顺带给出同目录其它文件名 (便于发现 `xxx (1).json` 这类垃圾副本)
     */
    @android.webkit.JavascriptInterface
    fun probePublicFiles(name: String): String {
        val n = safeName(name)
        return runCatching {
            val dir = legacyDir()
            val f = File(dir, n)
            val mediaStoreUri = findOwnFileUri(n)
            var mediaBytes = -1
            if (mediaStoreUri != null) {
                mediaBytes = runCatching {
                    cr.openInputStream(mediaStoreUri)?.use { it.readBytes().size } ?: -1
                }.getOrDefault(-1)
            }
            val listed = runCatching { dir.listFiles()?.map { it.name }?.sorted() ?: emptyList<String>() }
                .getOrDefault(emptyList())
            JSONObject()
                .put("sdk", Build.VERSION.SDK_INT)
                .put("dir", dir.absolutePath)
                .put("dirExists", dir.isDirectory)
                .put("dirReadable", dir.canRead())
                /** 是否已拿到「所有文件访问权限」—— 这一项为 true 时读/写都走文件路径, 数据必定能读回 */
                .put("allFilesAccess", hasAllFilesAccess())
                .put("useDirectFile", useDirectFile())
                .put("inMediaStore", mediaStoreUri != null)
                .put("mediaStoreBytes", mediaBytes)
                .put("onDisk", f.isFile)
                .put("fileReadable", f.canRead())
                .put("fileBytes", if (f.isFile) f.length() else -1)
                .put("fileHead", runCatching { f.readText().take(80) }.getOrDefault(""))
                .put("listed", JSONArray(listed))
                .toString()
        }.getOrElse { "err:${it.message}" }
    }

    private fun legacyDir(): File = File(
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
        "NoriDroid"
    )

    private fun safeName(name: String): String =
        name.replace(Regex("[^A-Za-z0-9._-]"), "_")
            .takeIf { it.isNotBlank() && it != "." && it != ".." }
            ?: "data"

    

    @android.webkit.JavascriptInterface
    fun fetchModels(baseUrl: String, apiKey: String) {
        ioExecutor.execute {
            postToJs("__noriModelsRes", fetchModelsSync(baseUrl, apiKey))
        }
    }

    @android.webkit.JavascriptInterface
    fun chat(baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String) {
        ioExecutor.execute {
            postToJs("__noriChatRes", chatSync(baseUrl, apiKey, model, messagesJson, thinkingMode))
        }
    }

    private class PendingChat(private val lookLease: String?) {
        fun bubbleVision() = lookLease != null && android.os.Build.VERSION.SDK_INT >= 34 &&
            LookService.isBubble(lookLease)

        fun requireVisible() {
            if (lookLease != null && (android.os.Build.VERSION.SDK_INT < 34 || !LookService.valid(lookLease))) {
                throw java.io.IOException("共享已停止，请重新授权")
            }
        }
        @Volatile var cancelled = false
        val connection = java.util.concurrent.atomic.AtomicReference<HttpURLConnection?>(null)
    }
    private val pendingChats = java.util.concurrent.ConcurrentHashMap<String, PendingChat>()

    @android.webkit.JavascriptInterface
    fun chatRequest(requestId: String, baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String) {
        enqueueChatRequest(requestId, baseUrl, apiKey, model, messagesJson, thinkingMode, null)
    }

    @android.webkit.JavascriptInterface
    fun chatRequestWithMemory(requestId: String, baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, expected: String) {
        enqueueChatRequest(requestId, baseUrl, apiKey, model, messagesJson, thinkingMode, expected)
    }

    @android.webkit.JavascriptInterface
    fun chatRequestForLook(requestId: String, baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, lease: String) {
        enqueueChatRequest(requestId, baseUrl, apiKey, model, messagesJson, thinkingMode, null, lease)
    }

    private fun enqueueChatRequest(requestId: String, baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, expected: String?, lookLease: String? = null) {
        val tag = nextTag()
        val pending = PendingChat(lookLease)
        pendingChats[requestId] = pending
        ioExecutor.execute {
            try {
                if (pending.cancelled) return@execute
                val result = chatSync(baseUrl, apiKey, model, messagesJson, thinkingMode, pending, expected, tag) {
                    if (expected != null && !pending.cancelled) postToJs("__noriChatAccepted", requestId)
                }
                if (!pending.cancelled) postToJs("__noriChatRes", JSONObject(result).put("requestId", requestId).toString())
            } finally {
                pending.connection.getAndSet(null)?.disconnect()
                pendingChats.remove(requestId, pending)
            }
        }
    }

    @android.webkit.JavascriptInterface
    fun chatRequestStop(requestId: String) {
        pendingChats[requestId]?.let {
            it.cancelled = true
            it.connection.getAndSet(null)?.disconnect()
        }
    }

    
    private val chatToken = AtomicLong(0)

    /** 最近一次真正发起的 chatStream 的代次; chatStop 用它判断"有没有更新的流已经起来"。 */
    private val latestStartedToken = AtomicLong(0)


    @android.webkit.JavascriptInterface
    fun chatStream(baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String) {
        enqueueChatStream(baseUrl, apiKey, model, messagesJson, thinkingMode, null)
    }

    @android.webkit.JavascriptInterface
    fun chatStreamWithMemory(baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, expected: String) {
        enqueueChatStream(baseUrl, apiKey, model, messagesJson, thinkingMode, expected)
    }

    @android.webkit.JavascriptInterface
    fun chatStreamWithMemoryReceipt(requestId: String, baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, expected: String) {
        enqueueChatStream(baseUrl, apiKey, model, messagesJson, thinkingMode, expected, requestId)
    }

    private fun enqueueChatStream(baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, expected: String?, requestId: String? = null) {
        val tag = nextTag()
        val token = chatToken.incrementAndGet()
        latestStartedToken.set(token)
        chatConnection.getAndSet(null)?.disconnect()
        ioExecutor.execute {
            chatStreamSync(token, baseUrl, apiKey, model, messagesJson, thinkingMode, expected, requestId, tag)
        }
    }

    
    @android.webkit.JavascriptInterface
    fun chatStop() {
        // 先取当前代次再自增: 顺序不能反, 否则拿不到"被停的是哪一路"。
        val stoppingToken = chatToken.get()
        chatToken.incrementAndGet()
        chatConnection.getAndSet(null)?.disconnect()
        postChatStop(stoppingToken, JSONObject().put("message", "已停止").toString())
    }


    /**
     * 投递「已停止」，但要证明"此刻没有一条更新的流已经起来"。
     *
     * 旧实现用 postChatNow 无条件下发: chatStop 自增代次后, 若在 mainHandler 真正执行前
     * 用户已发出下一条 chatStream (代次再增), 这条迟到的「已停止」就会打进**新请求**,
     * 使其一开场就报错。
     *
     * 判定条件用 `latestStartedToken` 而不是 `chatToken` 本身:
     *   - chatStream 会把 latestStartedToken 记为它自己那一路;
     *   - chatStop 只自增 chatToken、不碰 latestStartedToken。
     * 于是"停掉最新一路后没有新流"时 latestStartedToken == stoppingToken → 投递;
     * 已有新流时 latestStartedToken > stoppingToken → 丢弃。
     * 若改用 `chatToken.get() == stoppingToken + 1`，连续两次点停止会把两次都丢掉,
     * 用户第二次停止就失效了 —— 这是实测抓到的边界。
     */
    private fun postChatStop(stoppingToken: Long, json: String) {
        mainHandler.post {
            if (latestStartedToken.get() != stoppingToken) return@post
            runCatching {
                webView?.evaluateJavascript("window.__noriChatError && window.__noriChatError(${JSONObject.quote(json)})", null)
            }
        }
    }

    
    private fun postChat(fn: String, json: String, token: Long) {
        mainHandler.post {
            if (token != chatToken.get()) return@post
            runCatching {
                webView?.evaluateJavascript("window.$fn && window.$fn(${JSONObject.quote(json)})", null)
            }
        }
    }

    private fun chatStreamSync(token: Long, baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, expected: String?, requestId: String?, tag: UsageLedger.Tag) {
        val attempt = ledger.Attempt(tag, UsageLedger.modelPlan(baseUrl, model, apiKey), site = UsageLedger.siteId(baseUrl))
        var conn: HttpURLConnection? = null
        var reader: BufferedReader? = null
        try {
            val base = normalizeBase(baseUrl)
            val req = JSONObject()
                .put("model", model)
                .put("messages", JSONArray(messagesJson))
                .put("stream", true)
            // DeepSeek 思考模式: 前端已按"端点含 deepseek"算好三态 (见 web 侧 resolveThinking)。
            // 「关」也要显式传 disabled —— DeepSeek 的默认是**打开**的, 不传等于不生效。
            putThinking(req, thinkingMode)
            if (Uri.parse(base).host in setOf("api.openai.com", "api.deepseek.com"))
                req.put("stream_options", JSONObject().put("include_usage", true))
            val active = open(base + "/chat/completions", "POST", apiKey, "application/json", req.toString(), onConnection = { connection ->
                conn = connection
                requireCurrentMemorySnapshot(expected)
                if (token != chatToken.get()) throw java.io.IOException("已停止")
                chatConnection.set(connection)
                if (token != chatToken.get()) throw java.io.IOException("已停止")
                attempt.start()
            })
            conn = active
            if (token != chatToken.get()) {
                active.disconnect()
                return
            }
            val code = active.responseCode
            if (code !in 200..299) {
                val msg = runCatching { active.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrElse { "" }
                postChat("__noriChatError", JSONObject().put("message", "HTTP $code ${msg.orEmpty().take(300)}").toString(), token)
                return
            }
            if (requestId != null) postChat("__noriChatStreamAccepted", requestId, token)
            else if (expected != null) postChat("__noriChatDispatched", "", token)
            reader = BufferedReader(InputStreamReader(active.inputStream, Charsets.UTF_8))
            var sse = false
            var first = true
            var replyComplete = false
            val full = StringBuilder()
            while (token == chatToken.get()) {
                val line = reader.readLine() ?: break
                val t = line.trim()
                if (t.isEmpty()) continue
                if (t.startsWith(":")) continue
                if (first) {
                    sse = t.startsWith("data:")
                    first = false
                }
                if (!sse) {
                    full.append(t)
                    continue
                }
                if (!t.startsWith("data:")) continue
                val payload = t.removePrefix("data:").trim()
                if (payload == "[DONE]") {
                    replyComplete = true
                    break
                }
                try {
                    val json = JSONObject(payload)
                    attempt.collect(json)
                    val choice = json.optJSONArray("choices")?.optJSONObject(0)
                    if ((choice?.opt("finish_reason") as? String)?.isNotBlank() == true) replyComplete = true
                    val deltaObj = choice?.optJSONObject("delta")
                    // 只接受真正的字符串增量; content 为 null 或缺省 (角色声明/空增量) 直接跳过,
                    // 避免 org.json 把显式 null 变成字符串 "null" 打进正文
                    val content = deltaObj?.opt("content")
                    if (content is String && content.isNotBlank()) {
                        full.append(content)
                        postChat("__noriChatDelta", content, token)
                    }
                } catch (_: Exception) {
                    // 跳过无法解析的 SSE 行
                }
            }
            if (token != chatToken.get()) {
                postChat("__noriChatError", JSONObject().put("message", "已停止").toString(), token)
                return
            }
            var resultText = full.toString()
            if (!sse) {
                // 非 SSE 响应 (兼容某些代理): 整段 JSON 解析
                val json = JSONObject(full.toString())
                attempt.collect(json)
                if (json.has("error")) {
                    val err = json.optJSONObject("error")?.optString("message") ?: json.optString("error")
                    postChat("__noriChatError", JSONObject().put("message", err.ifBlank { "接口返回错误" }).toString(), token)
                    return
                }
                val content = json.optJSONArray("choices")
                    ?.optJSONObject(0)
                    ?.optJSONObject("message")
                    ?.optString("content")
                    .orEmpty()
                if (content.isNotBlank()) {
                    resultText = content
                    postChat("__noriChatDelta", content, token)
                }
            }
            attempt.completed = !sse || replyComplete
            postChat("__noriChatDone", JSONObject().put("ok", true).put("content", resultText)
                .put("replyComplete", !sse || replyComplete).toString(), token)
        } catch (e: Exception) {
            if (token == chatToken.get()) {
                postChat("__noriChatError", JSONObject().put("message", e.message ?: "流式请求失败").toString(), token)
            }
        } finally {
            attempt.finish(token != chatToken.get())
            runCatching { reader?.close() }
            conn?.let {
                chatConnection.compareAndSet(it, null)
                runCatching { it.disconnect() }
            }
        }
    }

    
    @android.webkit.JavascriptInterface
    fun checkFishBalance(apiKey: String, baseUrl: String) {
        ioExecutor.execute {
            postToJs("__noriFishBalanceRes", checkFishBalanceSync(apiKey, baseUrl))
        }
    }

    
    @android.webkit.JavascriptInterface
    fun checkDeepSeekBalance(apiKey: String, baseUrl: String) {
        ioExecutor.execute {
            postToJs("__noriDeepseekBalanceRes", checkDeepSeekBalanceSync(apiKey, baseUrl))
        }
    }

    /* ---------------- 在线人数: 匿名心跳 (2026-10-21) ---------------- */

    /**
     * 「此刻在线」心跳: JS 侧每 5 分钟调一次, 结果回传 window.__noriPresenceRes(JSON)。
     *
     * 为什么走原生而不是 WebView fetch:
     * - `WebAssets.ALLOWED_SUBRESOURCE_DOMAINS` 只放行 appassets + pinme.dev,
     *   加一个计数服务域等于扩大**所有页面**可访问的域;
     * - 原生这条通道 (`ioExecutor` + HttpURLConnection + postToJs) 已经是余额查询/下载
     *   在用的成熟路径, 还能把超时压到 5s。
     *
     * 当前后端是 CloudBase（腾讯云开发）PostgreSQL 的 PostgREST RPC (2026-10-23 起):
     * 地址形如 `https://<envId>.api.tcloudbasegateway.com/v1/rdb/rest/rpc/presence_heartbeat`,
     * 需要 `Authorization: Bearer <Publishable Key>`。旧 Cloudflare 后端不需要 key, 传空串即可.
     *
     * 上报内容只有随机安装 ID + 版本号; 不含任何设备标识或聊天数据。
     * 服务端地址与 key 由 JS 侧传入 (留空时 JS 根本不会调这里)。
     */
    @android.webkit.JavascriptInterface
    fun presencePing(url: String, id: String, version: String, apiKey: String) {
        ioExecutor.execute {
            val out = runCatching {
                val u = URL(url)
                require(u.protocol == "https") { "在线人数服务必须使用 HTTPS" }
                require(id.length in 16..64 && id.all { it.isLetterOrDigit() || it == '-' || it == '_' }) {
                    "安装 ID 非法"
                }
                require(version.isNotEmpty() && version.length <= 32 && '\n' !in version && '\r' !in version) {
                    "版本号非法"
                }
                require(apiKey.length <= 4096 && '\n' !in apiKey && '\r' !in apiKey) { "API key 非法" }
                // 只发 p_id/p_v: PostgREST RPC 要求 body 字段和 SQL 函数参数一一对应；
                // 参数不能叫 id（会和表列 id 冲突，42702 ambiguous）
                val body = JSONObject()
                    .put("p_id", id)
                    .put("p_v", version)
                    .toString()
                val headers = mutableMapOf("Accept" to "application/json")
                if (apiKey.isNotBlank()) headers["Authorization"] = "Bearer $apiKey"
                // 心跳必须快，但跨境/弱网首连（DNS + TLS）可能超过 5s：
                // 给 8s，配合 JS 侧 20s 兜底；失败后 15s 就会重试。
                val conn = open(
                    url,
                    "POST",
                    "",
                    "application/json",
                    body,
                    headers,
                ) {
                    it.connectTimeout = 8_000
                    it.readTimeout = 8_000
                }
                val json = JSONObject(conn.readBody())
                JSONObject()
                    .put("ok", true)
                    .put("online", json.optInt("online", 0))
                    .put("today", json.optInt("today", 0))
                    .put("ts", json.optLong("ts", System.currentTimeMillis()))
                    .toString()
            }.getOrElse { e ->
                JSONObject()
                    .put("ok", false)
                    .put("message", e.message ?: "在线人数心跳失败")
                    .toString()
            }
            postToJs("__noriPresenceRes", out)
        }
    }

    
    private val ttsToken = AtomicLong(0)
    private val voiceTask = java.util.concurrent.atomic.AtomicReference<String?>()

    @android.webkit.JavascriptInterface
    fun labelVoiceTask(task: String) {
        voiceTask.set(UsageLedger.tag("radio", task).task)
    }

    private fun nextVoice() = UsageLedger.Tag("speech", voiceTask.getAndSet(null) ?: java.util.UUID.randomUUID().toString())

    
    @android.webkit.JavascriptInterface
    fun ttsStream(
        baseUrl: String,
        apiKey: String,
        model: String,
        referenceId: String,
        format: String,
        chunkLength: Int,
        latency: String,
        text: String
    ) {
        val task = nextVoice()
        val token = ttsToken.incrementAndGet()
        ioExecutor.execute {
            ttsStreamSync(task, token, baseUrl, apiKey, model, referenceId, format, chunkLength, latency, text)
        }
    }

    
    @android.webkit.JavascriptInterface
    fun ttsStop() {
        ttsToken.incrementAndGet()
    }

    
    private fun postTts(fn: String, json: String, token: Long) {
        mainHandler.post {
            if (token != ttsToken.get()) return@post
            runCatching {
                webView?.evaluateJavascript("window.$fn && window.$fn(${JSONObject.quote(json)})", null)
            }
        }
    }

    
    @android.webkit.JavascriptInterface
    fun listVoices(apiKey: String, baseUrl: String) {
        ioExecutor.execute {
            postToJs("__noriVoicesRes", listVoicesSync(apiKey, baseUrl))
        }
    }

    
    private fun listVoicesSync(apiKey: String, baseUrl: String): String {
        return runCatching {
            val base = ServiceEndpoint.normalizeVoice(baseUrl).removeSuffix("/v1")
            
            val conn = open("$base/model?self=true&page_size=50&sort_by=score", "GET", apiKey, null, null)
            val body = conn.readBody()
            val json = JSONObject(body)
            val items = json.optJSONArray("items") ?: JSONArray()
            val voices = JSONArray()
            for (i in 0 until items.length()) {
                val o = items.optJSONObject(i) ?: continue
                if (o.optString("type", "") != "tts") continue
                if (o.optString("state", "") != "trained") continue
                val id = o.optString("_id", "")
                if (id.isBlank()) continue
                val title = o.optString("title", id)
                voices.put(JSONObject().put("id", id).put("title", title))
            }
            JSONObject().put("ok", true).put("voices", voices).toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "拉取音色列表失败").toString()
        }
    }

    
    private fun ttsStreamSync(
        task: UsageLedger.Tag,
        token: Long,
        baseUrl: String,
        apiKey: String,
        model: String,
        referenceId: String,
        format: String,
        chunkLength: Int,
        latency: String,
        text: String
    ) {
        if (text.isBlank()) {
            postTts("__noriTtsError", JSONObject().put("message", "TTS 文本为空").toString(), token)
            return
        }
        val attempt = ledger.Attempt(task, UsageLedger.plan("Fish Audio", model, apiKey), text.codePointCount(0, text.length), UsageLedger.siteId(baseUrl))
        try {
            val base = ServiceEndpoint.normalizeVoice(baseUrl)
            val req = JSONObject()
                .put("text", text)
                .put("format", if (format.isBlank()) "mp3" else format)
                .put("streaming", true)
                .put("chunk_length", if (chunkLength in 100..500) chunkLength else 120)
                .put("latency", if (latency.isBlank()) "normal" else latency)
            if (referenceId.isNotBlank()) req.put("reference_id", referenceId)
            val headers = if (model.isNotBlank()) mapOf("model" to model) else null
            val conn = open(base + "/v1/tts", "POST", apiKey, "application/json", req.toString(), headers) { attempt.start() }
            val code = conn.responseCode
            if (code !in 200..299) {
                val msg = runCatching { conn.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrElse { "" }
                postTts("__noriTtsError", JSONObject().put("message", "HTTP $code ${msg.orEmpty().take(200)}").toString(), token)
                conn.disconnect()
                return
            }
            
            conn.inputStream.use { input ->
                val buf = ByteArray(16 * 1024)
                while (token == ttsToken.get()) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    val b64 = android.util.Base64.encodeToString(
                        if (n == buf.size) buf else buf.copyOf(n),
                        android.util.Base64.NO_WRAP
                    )
                    postTts("__noriTtsChunk", b64, token)
                }
            }
            if (token != ttsToken.get()) {
                postTts("__noriTtsError", JSONObject().put("message", "已停止").toString(), token)
            } else {
                attempt.completed = true
                postTts("__noriTtsDone", JSONObject().put("ok", true).toString(), token)
            }
        } catch (e: Exception) {
            if (token == ttsToken.get()) {
                postTts("__noriTtsError", JSONObject().put("message", e.message ?: "TTS 网络请求失败").toString(), token)
            }
        } finally { attempt.finish(token != ttsToken.get()) }
    }

    /* ---------------- 千问 CosyVoice (SSE 流式) ---------------- */

    private val cosyToken = AtomicLong(0)

    
    @android.webkit.JavascriptInterface
    fun cosyTtsStream(
        baseUrl: String,
        apiKey: String,
        model: String,
        voice: String,
        format: String,
        sampleRate: Int,
        rate: Double,
        text: String
    ) {
        val task = nextVoice()
        val token = cosyToken.incrementAndGet()
        ioExecutor.execute {
            cosyTtsStreamSync(task, token, baseUrl, apiKey, model, voice, format, sampleRate, rate, text)
        }
    }

    
    @android.webkit.JavascriptInterface
    fun cosyTtsStop() {
        cosyToken.incrementAndGet()
    }

    
    private fun postCosy(fn: String, json: String, token: Long) {
        mainHandler.post {
            if (token != cosyToken.get()) return@post
            runCatching {
                webView?.evaluateJavascript("window.$fn && window.$fn(${JSONObject.quote(json)})", null)
            }
        }
    }

    
    private fun cosyTtsStreamSync(
        task: UsageLedger.Tag,
        token: Long,
        baseUrl: String,
        apiKey: String,
        model: String,
        voice: String,
        format: String,
        sampleRate: Int,
        rate: Double,
        text: String
    ) {
        if (text.isBlank()) {
            postCosy("__noriTtsError", JSONObject().put("message", "TTS 文本为空").toString(), token)
            return
        }
        // 音色留空必须明确报错, 不能兜底成某个系统音色名。
        // 音色名是分模型的 (v3-flash 的"龙小淳"是 longxiaochun_v3, v2 是 longxiaochun_v2,
        // qwen-audio 系是 longanhuan_v3.1 这种写法), 裸 longxiaochun 对任何模型都无效,
        // 发出去只会换回一句 Engine error [411], 不点明原因。
        //
        // 注意: 这是 Web 侧 streamCosyTTS 之外的最后一道兜底, 正常情况下走不到 (Web 先拦)。
        // 文案与 web-src/src/services/tts/cosyvoice.ts 的 COSY_NO_VOICE_ERROR 保持一致 ——
        // 跨语言没法共用常量, 改一边时另一边要一起改, 否则两处说法会漂移。
        // "音色与模型不匹配"不在这里判: 那是 voiceId→model 的绑定关系, 只有 Web 侧有。
        if (voice.isBlank()) {
            postCosy("__noriTtsError", JSONObject().put("message", "请选择当前模型的音色，或填入对应的复刻音色 ID").toString(), token)
            return
        }
        val attempt = ledger.Attempt(task, UsageLedger.plan("CosyVoice", model, apiKey), text.codePointCount(0, text.length), UsageLedger.siteId(baseUrl))
        try {
            val base = ServiceEndpoint.normalizeVoice(baseUrl).removeSuffix("/v1")
            val fmt = if (format.isBlank()) "mp3" else format
            val sr = if (sampleRate in 8000..48000) sampleRate else 24000
            val rt = if (rate in 0.5..2.0) rate else 1.0
            val req = JSONObject()
                .put("model", if (model.isBlank()) "cosyvoice-v3.5-flash" else model)
                .put("input", JSONObject()
                    .put("text", text)
                    .put("voice", voice)
                    .put("format", fmt)
                    .put("sample_rate", sr)
                    .put("rate", rt))
                // 兼容旧版 DashScope 参数位置: 新旧网关各认各的, 两个都发最稳
                .put("parameters", JSONObject()
                    .put("format", fmt)
                    .put("sample_rate", sr)
                    .put("rate", rt))
            if (model == "qwen-audio-4-tts") req.remove("parameters")
            val headers = mapOf("X-DashScope-SSE" to "enable")
            val conn = open(base + "/api/v1/services/audio/tts/SpeechSynthesizer", "POST", apiKey, "application/json", req.toString(), headers) { attempt.start() }
            val code = conn.responseCode
            if (code !in 200..299) {
                val msg = runCatching { conn.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrElse { "" }
                postCosy("__noriTtsError", JSONObject().put("message", "HTTP $code ${msg.orEmpty().take(200)}").toString(), token)
                conn.disconnect()
                return
            }
            val reader = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8))
            // 收到的音频 base64 总量 (用于判断是否真的拿到了音频)
            var audioLen = 0L
            // 非流式响应的整包 JSON (部分网关不认 SSE 头, 返回单条 JSON)
            val wholeBody = StringBuilder()
            // 事件里的音频 URL (SSE 或整包响应里 audio.url)
            var audioUrl = ""
            // 解析一条事件里的音频: 兼容 output.audio 为 字符串(base64) 或 对象 {data,url}
            fun consumeEvent(payload: String): Boolean {
                val json = JSONObject(payload)
                attempt.collect(json)
                val output = json.optJSONObject("output")
                    ?: json.optJSONObject("payload")?.optJSONObject("output")
                    ?: return false
                val errObj = output.optJSONObject("error")
                if (errObj != null) {
                    postCosy("__noriTtsError", JSONObject().put("message", errObj.optString("message", "CosyVoice 合成失败")).toString(), token)
                    return true
                }
                val audio = output.opt("audio")
                val b64 = when (audio) {
                    is JSONObject -> audio.opt("data") as? String ?: ""
                    is String -> audio
                    else -> ""
                }
                if (b64.isNotBlank()) {
                    audioLen += b64.length
                    postCosy("__noriTtsChunk", b64, token)
                } else if (audio is JSONObject) {
                    val u = audio.opt("url") as? String ?: ""
                    if (u.isNotBlank()) audioUrl = u
                }
                return output.optString("finish_reason", "") == "stop"
            }
            var stop = false
            while (token == cosyToken.get() && !stop) {
                val line = reader.readLine() ?: break
                val t = line.trim()
                if (t.isEmpty() || t.startsWith(":")) continue
                var payload = t
                if (t.startsWith("data:")) payload = t.removePrefix("data:").trim()
                if (payload == "[DONE]") break
                try {
                    stop = consumeEvent(payload)
                } catch (_: Exception) {
                    // 非 JSON 行 (如 event: xxx) 忽略; JSON 但结构不对则收进整包兜底
                    if (!t.startsWith("data:")) wholeBody.append(payload)
                }
            }
            // 兜底 1: 整条非流式 JSON 响应 (output.audio.url 下载 或 data 内联)
            if (audioLen == 0L && token == cosyToken.get() && wholeBody.isNotBlank()) {
                try {
                    stop = consumeEvent(wholeBody.toString())
                } catch (_: Exception) {
                    // 忽略
                }
            }
            // 兜底 2: 只有音频 URL 时下载并回传
            if (audioLen == 0L && token == cosyToken.get()) {
                if (audioUrl.isBlank()) {
                    audioUrl = runCatching {
                        JSONObject(wholeBody.toString()).optJSONObject("output")?.optJSONObject("audio")?.optString("url", "").orEmpty()
                    }.getOrElse { "" }
                }
                if (audioUrl.isNotBlank()) {
                    val bytes = downloadBytes(audioUrl)
                    if (bytes != null && bytes.isNotEmpty()) {
                        audioLen += bytes.size
                        postCosy("__noriTtsChunk", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP), token)
                    }
                }
            }
            if (token != cosyToken.get()) {
                postCosy("__noriTtsError", JSONObject().put("message", "已停止").toString(), token)
            } else {
                // 连接成功且流程正常结束: 即使音频为空 (如极短文本/纯标点) 也按成功结束处理,
                // 避免聊天逐句朗读时因个别空音频句误报"失败"。是否真的拿到音频由前端测试逻辑判断。
                attempt.completed = true
                postCosy("__noriTtsDone", JSONObject().put("ok", true).put("bytes", audioLen).toString(), token)
            }
        } catch (e: Exception) {
            if (token == cosyToken.get()) {
                postCosy("__noriTtsError", JSONObject().put("message", e.message ?: "CosyVoice 网络请求失败").toString(), token)
            }
        } finally { attempt.finish(token != cosyToken.get()) }
    }

    
    /* ---------------- 悬浮窗控制 ---------------- */

    /** 检查悬浮窗权限是否已授权 */
    @android.webkit.JavascriptInterface
    fun canFloat(): Boolean {
        return runCatching {
            android.provider.Settings.canDrawOverlays(appContext)
        }.getOrDefault(false)
    }

    /** 打开悬浮窗权限设置页 */
    @android.webkit.JavascriptInterface
    fun requestFloatPermission() {
        mainHandler.post {
            try {
                val act = appContext as? Activity ?: return@post
                val intent = Intent(
                    android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${act.packageName}")
                )
                act.startActivity(intent)
            } catch (_: Exception) { /* 忽略 */ }
        }
    }

    /**
     * 启动悬浮窗服务 (应用上下文: 应用退出后悬浮窗内也可控制)。
     *
     * 用 FloatService.startShow() 而非裸 startService: 后者在应用处于"空闲/待机"状态时会被
     * 系统拒绝并抛 IllegalStateException, 而这正是"悬浮窗偶尔静默不出现"的原因 (B3)。
     * 详见 FloatService.startShow 的注释。
     */
    @android.webkit.JavascriptInterface
    fun showFloat() {
        mainHandler.post {
            try {
                if (!android.provider.Settings.canDrawOverlays(appContext)) return@post
                FloatService.startShow(appContext)
            } catch (e: Exception) {
                // 不吞: 悬浮窗起不来时留下可查的证据, 而不是"点了没反应"
                Log.w(TAG, "showFloat failed", e)
                LifecycleLog.record(appContext, "floatStartFailed", "showFloat: ${e.javaClass.simpleName}: ${e.message}")
            }
        }
    }

    /**
     * 关闭悬浮窗服务。
     *
     * 这里保持普通 startService (而非 startForegroundService): ACTION_HIDE 会 stopSelf(),
     * 而 startForegroundService 拉起的服务若在进入前台前结束, 系统会判定
     * "Context.startForegroundService() did not then call Service.startForeground()" 并杀掉进程
     * (AOSP ActiveServices.bringDownServiceLocked)。服务已在运行时 startRequested 已为 true,
     * 不受后台启动限制, 普通 startService 足够。
     */
    @android.webkit.JavascriptInterface
    fun hideFloat() {
        mainHandler.post {
            try {
                val intent = Intent(appContext, FloatService::class.java).setAction(FloatService.ACTION_HIDE)
                appContext.startService(intent)
            } catch (e: Exception) {
                Log.w(TAG, "hideFloat failed", e)
            }
        }
    }

    /** 记录"退出后显示悬浮窗"开关 (原生 SharedPreferences, 退出判断不依赖 settings.json) */
    @android.webkit.JavascriptInterface
    fun setFloatEnabled(enable: Boolean) {
        mainHandler.post {
            try {
                appContext.getSharedPreferences("float_enabled_prefs", Context.MODE_PRIVATE)
                    .edit().putBoolean("float_enabled", enable).apply()
            } catch (_: Exception) { /* 忽略 */ }
        }
    }

    /** 悬浮窗聊天气泡: 关闭 (finish FloatBubbleActivity) */
    @android.webkit.JavascriptInterface
    fun openMainPanel(target: String) {
        if (target !in setOf("look", "radio")) return
        mainHandler.post {
            appContext.startActivity(Intent(appContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("nori_open_look", target == "look"))
        }
    }

    @android.webkit.JavascriptInterface
    fun closeFloatBubble() {
        mainHandler.post {
            try {
                (appContext as? Activity)?.finish()
            } catch (_: Exception) { /* 忽略 */ }
        }
    }

    /** 悬浮窗页面: 上报模型脚底 Y (相对悬浮窗窗口) → 对话框顶部贴住 Nori 脚底 */
    @android.webkit.JavascriptInterface
    fun setFloatModelFeet(feetY: Int) {
        FloatService.modelFeetY = feetY
    }

    /** 悬浮窗页面: 上报模型身体矩形 (相对悬浮窗窗口, 物理像素) → 只在模型身上点按才弹气泡 */
    @android.webkit.JavascriptInterface
    fun setFloatModelRect(l: Int, t: Int, r: Int, b: Int) {
        FloatService.reportModelRect(intArrayOf(l, t, r, b))
    }

    @android.webkit.JavascriptInterface
    fun setFloatModelGeometry(l: Int, t: Int, r: Int, b: Int, canvasWidth: Int, canvasHeight: Int) {
        FloatService.reportModelRect(intArrayOf(l, t, r, b), canvasWidth, canvasHeight)
    }

    @android.webkit.JavascriptInterface
    fun beginFloatModelGeometry(): Long = FloatService.beginModelGeometry()

    @android.webkit.JavascriptInterface
    fun setFloatVisibleGeometry(json: String) {
        try {
            val value = JSONObject(json)
            fun rect(key: String): IntArray {
                val array = value.getJSONArray(key)
                require(array.length() == 4)
                return IntArray(4) { array.getInt(it) }
            }
            FloatService.reportVisibleGeometry(FloatingModelGeometry(
                value.getLong("generation"), value.getLong("revision"), value.getInt("width"), value.getInt("height"),
                rect("crop"), rect("hit"), value.getInt("feet"), value.getBoolean("precise"),
            ))
        } catch (error: Exception) { Log.w(TAG, "invalid float geometry", error) }
    }

    @android.webkit.JavascriptInterface
    fun resetFloatWindow() { FloatService.resetWindow(appContext) }

    @android.webkit.JavascriptInterface
    fun floatFrameDrawn(request: Long) { FloatService.reportFrameDrawn(request) }

    /** 聊天气泡: 表情/动作标记 → 转发给悬浮窗 Nori 播放 (主 App 同规则驱动表演) */
    @android.webkit.JavascriptInterface
    fun playFloatMarker(emotion: String, motion: String) {
        mainHandler.post {
            try {
                val intent = Intent(appContext, FloatService::class.java)
                    .setAction(FloatService.ACTION_PLAY_MARKER)
                    .putExtra("emotion", emotion)
                    .putExtra("motion", motion)
                appContext.startService(intent)
            } catch (e: Exception) {
                // 表演指令失败不影响主流程; 记一行日志, 免得"点了没反应"无从查起
                Log.w(TAG, "playFloatMarker failed", e)
            }
        }
    }

    /** 聊天气泡: 回复正文关键词兜底表演 (标记缺失时, 与主 App 关键词规则一致) */
    @android.webkit.JavascriptInterface
    fun playFloatByText(text: String) {
        mainHandler.post {
            try {
                val intent = Intent(appContext, FloatService::class.java)
                    .setAction(FloatService.ACTION_PLAY_BY_TEXT)
                    .putExtra("text", text)
                appContext.startService(intent)
            } catch (e: Exception) {
                Log.w(TAG, "playFloatByText failed", e)
            }
        }
    }

    /** 悬浮窗: 渲染分辨率设置 (x) → 通知悬浮窗页面实时生效 */
    @android.webkit.JavascriptInterface
    fun setFloatRenderScale(scale: Double) {
        mainHandler.post {
            try {
                val intent = Intent(appContext, FloatService::class.java)
                    .setAction(FloatService.ACTION_RENDER_SCALE)
                    .putExtra("scale", scale)
                appContext.startService(intent)
            } catch (e: Exception) {
                Log.w(TAG, "setFloatRenderScale failed", e)
            }
        }
    }

    private fun checkFishBalanceSync(apiKey: String, baseUrl: String): String {
        return runCatching {
            
            val base = ServiceEndpoint.normalizeVoice(baseUrl).removeSuffix("/v1")
            val conn = open("$base/wallet/self/api-credit", "GET", apiKey, null, null)
            val body = conn.readBody()
            val json = JSONObject(body)
            val credit = json.optString("credit", "")
            JSONObject()
                .put("ok", true)
                .put("credit", credit)
                .put("hasFreeCredit", json.optBoolean("has_free_credit", false))
                .toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "查询 Fish Audio 余额失败").toString()
        }
    }

    
    private fun checkDeepSeekBalanceSync(apiKey: String, baseUrl: String): String {
        return runCatching {
            
            val base = normalizeBase(baseUrl)
                .removeSuffix("/chat/completions")
                .removeSuffix("/v1")
            val conn = open("$base/user/balance", "GET", apiKey, null, null)
            val body = conn.readBody()
            val json = JSONObject(body)
            val infos = json.optJSONArray("balance_infos")
            val lines = StringBuilder()
            if (infos != null) {
                for (i in 0 until infos.length()) {
                    val o = infos.optJSONObject(i) ?: continue
                    val cur = o.optString("currency", "")
                    val total = o.optString("total_balance", "")
                    val granted = o.optString("granted_balance", "")
                    val topped = o.optString("topped_up_balance", "")
                    if (lines.length > 0) lines.append("\n")
                    lines.append("$cur 总余额 $total（赠送 $granted + 充值 $topped）")
                }
            }
            JSONObject()
                .put("ok", true)
                .put("isAvailable", json.optBoolean("is_available", true))
                .put("balance", if (lines.isEmpty()) "无余额信息" else lines.toString())
                .toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "查询 DeepSeek 余额失败").toString()
        }
    }

    /* ---------------- 千问 (DashScope) 余额查询 ----------------
     * 千问官方没有公开的 HTTP 余额查询接口 (仅控制台可看)。
     * 这里尝试常见的 accounts/balance 端点: 自建网关可能实现,
     * 官方端点则返回明确提示, 引导用户去控制台查看。
     */
    @android.webkit.JavascriptInterface
    fun checkCosyBalance(apiKey: String, baseUrl: String) {
        ioExecutor.execute {
            postToJs("__noriCosyBalanceRes", checkCosyBalanceSync(apiKey, baseUrl))
        }
    }

    private fun checkCosyBalanceSync(apiKey: String, baseUrl: String): String {
        val base = runCatching { ServiceEndpoint.normalizeVoice(baseUrl).removeSuffix("/v1") }
            .getOrElse { return JSONObject().put("ok", false).put("message", "请检查千问语音服务地址").toString() }
        // 依次尝试常见端点
        val endpoints = listOf(
            "$base/api/v1/accounts/balance",
            "$base/api/v1/user/balance",
            "$base/accounts/balance",
        )
        var lastMsg = "未找到余额接口"
        for (ep in endpoints) {
            val r = runCatching {
                val conn = open(ep, "GET", apiKey, null, null)
                val code = conn.responseCode
                val body = runCatching {
                    if (code in 200..299) conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
                    else conn.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) }.orEmpty()
                }.getOrElse { "" }
                conn.disconnect()
                Triple(code, body, "")
            }.getOrElse { Triple(-1, "", it.message ?: "网络错误") }
            val (code, body, errMsg) = r
            if (code in 200..299) {
                return runCatching {
                    val json = JSONObject(body)
                    // 兼容多种字段命名
                    val out = json.optJSONObject("data") ?: json
                    val balance = out.optString("current_balance", "")
                        .ifBlank { out.optString("balance", "") }
                        .ifBlank { out.optString("available_balance", "") }
                        .ifBlank { out.optString("total_balance", "") }
                    JSONObject()
                        .put("ok", true)
                        .put("balance", balance.ifBlank { body.take(200) })
                        .toString()
                }.getOrElse {
                    JSONObject().put("ok", true).put("balance", body.take(200)).toString()
                }
            }
            lastMsg = if (code == 404) "官方未开放余额查询接口" else "HTTP $code ${body.take(120)}"
            if (code != 404) break
        }
        return JSONObject()
            .put("ok", false)
            .put("message", "千问/DashScope 官方未提供公开余额查询接口。请在千问控制台(账单页)查看余额。($lastMsg)")
            .toString()
    }

    private fun postToJs(fn: String, json: String) {
        mainHandler.post {
            runCatching {
                webView?.evaluateJavascript(
                    "window.$fn && window.$fn(${JSONObject.quote(json)})",
                    null
                )
            }
        }
    }

    private fun fetchModelsSync(baseUrl: String, apiKey: String): String {
        return runCatching {
            val base = normalizeBase(baseUrl)
            val conn = open(base + "/models", "GET", apiKey, null, null)
            val body = conn.readBody()
            val json = JSONObject(body)
            val arr = json.optJSONArray("data") ?: JSONArray()
            val names = JSONArray()
            for (i in 0 until arr.length()) {
                val id = arr.optJSONObject(i)?.optString("id")
                if (!id.isNullOrBlank()) names.put(id)
            }
            JSONObject().put("ok", true).put("models", names).toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "拉取模型失败").toString()
        }
    }

    private fun chatSync(baseUrl: String, apiKey: String, model: String, messagesJson: String, thinkingMode: String, pending: PendingChat? = null, expected: String? = null, tag: UsageLedger.Tag = UsageLedger.Tag(), onAccepted: (() -> Unit)? = null): String {
        val attempt = ledger.Attempt(tag, UsageLedger.modelPlan(baseUrl, model, apiKey), site = UsageLedger.siteId(baseUrl))
        return try { runCatching {
            val base = normalizeBase(baseUrl)
            val req = JSONObject()
                .put("model", model)
                .put("messages", JSONArray(messagesJson))
                .put("stream", false)
            if (pending?.bubbleVision() == true) req.put("max_tokens", 384)
            putThinking(req, thinkingMode)
            val conn = open(base + "/chat/completions", "POST", apiKey, "application/json", req.toString(), onConnection = { connection ->
                pending?.connection?.set(connection)
                pending?.requireVisible()
                requireCurrentMemorySnapshot(expected)
                if (pending?.cancelled == true) {
                    connection.disconnect()
                    throw java.io.IOException("已停止")
                }
            }, beforeWrite = {
                pending?.requireVisible()
                if (pending?.cancelled == true) throw java.io.IOException("已停止")
                attempt.start()
            })
            val body = conn.readBody(onAccepted)
            pending?.requireVisible()
            val json = JSONObject(body)
            attempt.collect(json)
            if (json.has("error")) {
                val err = json.optJSONObject("error")?.optString("message") ?: json.optString("error")
                return JSONObject().put("ok", false).put("message", err.ifBlank { "接口返回错误" }).toString()
            }
            val content = json.optJSONArray("choices")
                ?.optJSONObject(0)
                ?.optJSONObject("message")
                ?.optString("content")
                .orEmpty()
            attempt.completed = true
            JSONObject().put("ok", true).put("content", content).toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "请求失败").toString()
        } } finally { attempt.finish(pending?.cancelled == true) }
    }

    /**
     * DeepSeek 思考模式开关写进请求体。前端算好三态传过来（见 web 侧 `resolveThinking`）:
     * - `"enabled"`  → `thinking:{type:"enabled"}`
     * - `"disabled"` → `thinking:{type:"disabled"}` （**默认是开的**, 所以"关"必须显式传, 否则不生效）
     * - 其它/空串     → 不写这个字段 (非 DeepSeek 端点的请求体里绝不能出现它, 那是 DeepSeek 专有扩展)
     *
     * 只认这两个字面量: 前端传错值时宁可"不写", 也不要往别人的 API 上塞未知字段。
     */
    private fun putThinking(req: JSONObject, thinkingMode: String) {
        if (thinkingMode == "enabled" || thinkingMode == "disabled") {
            req.put("thinking", JSONObject().put("type", thinkingMode))
        }
    }

    private fun normalizeBase(base: String): String = ServiceEndpoint.normalize(base)

    private val ledger by lazy { UsageLedger.get(appContext) }
    private val usageTag = java.util.concurrent.atomic.AtomicReference<UsageLedger.Tag?>()
    @android.webkit.JavascriptInterface
    fun labelRequest(kind: String, task: String) { usageTag.set(UsageLedger.tag(kind, task)) }

    @android.webkit.JavascriptInterface
    fun monthCount(since: Long): Int = ledger.count(since)

    @android.webkit.JavascriptInterface
    fun readUsage(since: Long, beforeId: Long): String = ledger.report(since, beforeId)

    @android.webkit.JavascriptInterface
    fun readTaskUsage(task: String, beforeId: Long): String = ledger.report(0L, beforeId, task)

    private fun nextTag() = usageTag.getAndSet(null) ?: UsageLedger.Tag()

    private fun open(url: String, method: String, apiKey: String, contentType: String?, body: String?, extraHeaders: Map<String, String>? = null, beforeWrite: (() -> Unit)? = null, onConnection: ((HttpURLConnection) -> Unit)? = null): HttpURLConnection {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 60_000
            requestMethod = method
            instanceFollowRedirects = false
            if (apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer $apiKey")
            if (contentType != null) setRequestProperty("Content-Type", contentType)
            
            if (extraHeaders != null) {
                for ((k, v) in extraHeaders) setRequestProperty(k, v)
            }
        }
        onConnection?.invoke(conn)
        if (body != null) {
            conn.doOutput = true
            val bytes = body.toByteArray(Charsets.UTF_8)
            beforeWrite?.invoke()
            conn.outputStream.use {
                beforeWrite?.invoke()
                it.write(bytes)
            }
        }
        return conn
    }

    private fun HttpURLConnection.readBody(onAccepted: (() -> Unit)? = null): String {
        return try {
            if (responseCode in 200..299) {
                onAccepted?.invoke()
                inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
            }
            else {
                val msg = runCatching { errorStream.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrElse { "" }
                throw RuntimeException("HTTP ${responseCode} $msg".trim())
            }
        } finally {
            disconnect()
        }
    }

    /* ---------------- 千问 CosyVoice 声音克隆 ---------------- */

    /** 系统文件选择器选音频 (结果回传 __noriVoicePickedRes) */
    @android.webkit.JavascriptInterface
    fun pickVoiceFile() {
        mainHandler.post {
            try {
                val act = appContext as? Activity ?: return@post
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "audio/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                act.startActivityForResult(intent, REQ_PICK_VOICE)
            } catch (e: Exception) {
                postToJs("__noriVoicePickedRes", JSONObject().put("ok", false).put("message", e.message ?: "打开文件选择器失败").toString())
            }
        }
    }

    /** 聊天识图：打开系统相册，结果回传 window.__noriImagePickedRes。 */
    @android.webkit.JavascriptInterface
    fun pickImageFile(requestId: Int) {
        mainHandler.post {
            if (!beginImagePick(requestId)) return@post
            try {
                val act = appContext as? Activity ?: throw IllegalStateException("当前页面不可用")
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "image/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                act.startActivityForResult(intent, REQ_PICK_IMAGE)
            } catch (e: Exception) {
                imagePickRequestId = null
                postImageResult(requestId, JSONObject().put("ok", false).put("message", e.message ?: "打开相册失败"))
            }
        }
    }

    /** 聊天识图：调用系统相机拍摄，结果同样走图片回调。 */
    @android.webkit.JavascriptInterface
    fun captureImage(requestId: Int) {
        mainHandler.post {
            if (!beginImagePick(requestId)) return@post
            try {
                val act = appContext as? Activity ?: throw IllegalStateException("当前页面不可用")
                val dir = File(appContext.cacheDir, "chat-camera").apply { mkdirs() }
                val file = File.createTempFile("nori-", ".jpg", dir)
                pendingCameraFile = file
                val uri = FileProvider.getUriForFile(act, "${act.packageName}.chat.images", file)
                pendingCameraUri = uri
                val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                    putExtra(MediaStore.EXTRA_OUTPUT, uri)
                    clipData = ClipData.newRawUri("Nori 拍摄图片", uri)
                    addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                act.startActivityForResult(intent, REQ_CAPTURE_IMAGE)
            } catch (e: Exception) {
                pendingCameraFile?.delete()
                pendingCameraFile = null
                pendingCameraUri = null
                imagePickRequestId = null
                postImageResult(requestId, JSONObject().put("ok", false).put("message", e.message ?: "打开相机失败"))
            }
        }
    }

    private var pendingCameraUri: Uri? = null
    private var pendingCameraFile: File? = null
    private var imagePickRequestId: Int? = null

    private fun beginImagePick(requestId: Int): Boolean {
        if (imagePickRequestId != null) {
            postImageResult(requestId, JSONObject().put("ok", false).put("message", "请先结束上一次图片选择"))
            return false
        }
        imagePickRequestId = requestId
        return true
    }

    private fun postImageResult(requestId: Int, result: JSONObject) {
        postToJs("__noriImagePickedRes", result.put("requestId", requestId).toString())
    }

    private fun finishImageResult(resultCode: Int, data: Intent?, camera: Boolean) {
        val requestId = imagePickRequestId ?: return
        val uri = if (camera) pendingCameraUri else data?.data
        val cameraFile = if (camera) pendingCameraFile else null
        if (camera) { pendingCameraUri = null; pendingCameraFile = null }
        if (resultCode != Activity.RESULT_OK || uri == null) {
            cameraFile?.delete()
            imagePickRequestId = null
            postImageResult(requestId, JSONObject().put("ok", false).put("message", "未选择图片"))
            return
        }
        ioExecutor.execute {
            val result = try { compressImageForChat(uri) } finally { cameraFile?.delete() }
            mainHandler.post {
                imagePickRequestId = null
                postImageResult(requestId, result)
            }
        }
    }

    /** 采样解码、校正 EXIF 方向再缩图；仅返回压缩后的 JPEG，不保留原图。 */
    internal fun compressImageForChat(uri: Uri): JSONObject {
        var bitmap: Bitmap? = null
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IllegalStateException("无法读取图片")
            val maxEdge = 1280
            var sample = 1
            while (bounds.outWidth / sample > maxEdge * 2 || bounds.outHeight / sample > maxEdge * 2) sample *= 2
            val opts = BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 }
            val decoded = cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
                ?: throw IllegalStateException("无法读取图片")
            val edge = maxOf(decoded.width, decoded.height)
            var working = decoded
            bitmap = working
            if (edge > maxEdge) {
                val ratio = maxEdge.toFloat() / edge.toFloat()
                working = Bitmap.createScaledBitmap(decoded, (decoded.width * ratio).toInt().coerceAtLeast(1), (decoded.height * ratio).toInt().coerceAtLeast(1), true)
                bitmap = working
                if (working !== decoded) decoded.recycle()
            }
            val orientation = runCatching {
                cr.openInputStream(uri)?.use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }
            }.getOrNull() ?: ExifInterface.ORIENTATION_NORMAL
            val matrix = Matrix().apply {
                when (orientation) {
                    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> setScale(-1f, 1f)
                    ExifInterface.ORIENTATION_ROTATE_180 -> setRotate(180f)
                    ExifInterface.ORIENTATION_FLIP_VERTICAL -> setScale(1f, -1f)
                    ExifInterface.ORIENTATION_TRANSPOSE -> { setRotate(90f); postScale(-1f, 1f) }
                    ExifInterface.ORIENTATION_ROTATE_90 -> setRotate(90f)
                    ExifInterface.ORIENTATION_TRANSVERSE -> { setRotate(-90f); postScale(-1f, 1f) }
                    ExifInterface.ORIENTATION_ROTATE_270 -> setRotate(-90f)
                }
            }
            if (!matrix.isIdentity) {
                val oriented = Bitmap.createBitmap(working, 0, 0, working.width, working.height, matrix, true)
                bitmap = oriented
                if (oriented !== working) working.recycle()
                working = oriented
            }
            val output = ByteArrayOutputStream()
            var quality = 82
            do {
                output.reset()
                if (!working.compress(Bitmap.CompressFormat.JPEG, quality, output)) throw IllegalStateException("图片压缩失败")
                quality -= 8
            } while (output.size() > 1_500_000 && quality >= 58)
            if (output.size() > 1_500_000) throw IllegalStateException("图片压缩后仍过大，请选择更小的图片")
            JSONObject().put("ok", true)
                .put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP))
                .put("mime", "image/jpeg")
                .put("width", working.width)
                .put("height", working.height)
                .put("size", output.size())
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "图片处理失败")
        } catch (e: OutOfMemoryError) {
            JSONObject().put("ok", false).put("message", "图片太大，内存不足，请选择更小的图片")
        } finally {
            bitmap?.recycle()
        }
    }

    /* ---------------- 自定义文案人设 (2026-10-01 用户要求) ---------------- */

    /** 系统文件选择器选**文本文件**当人设提示词 (结果回传 __noriPersonaPickedRes)
     *
     *  与选音频那条**完全分开**: 请求码/回调名都不同, 免得两条流程互相抢结果。
     *  文本类没有干净的单一 MIME, 所以 type 先给文本通配再补 EXTRA_MIME_TYPES ——
     *  各家文件管理器实现不一, 给太窄会让 .md/.txt 直接灰掉选不中。
     *  (⚠ 注释里别写 text 加斜杠星号, Kotlin 的块注释会嵌套, 会把后面整段代码吃进注释里) */
    @android.webkit.JavascriptInterface
    fun pickPersonaFile() {
        mainHandler.post {
            try {
                val act = appContext as? Activity ?: return@post
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "text/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("text/*", "application/json", "application/octet-stream"))
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                act.startActivityForResult(intent, REQ_PICK_PERSONA)
            } catch (e: Exception) {
                postToJs("__noriPersonaPickedRes", JSONObject().put("ok", false).put("message", e.message ?: "打开文件选择器失败").toString())
            }
        }
    }

    /** 人设文件上限 200KB: 提示词再长也没用, 挡住误选的大文件把 WebView 卡死 */
    private val personaMaxBytes = 200 * 1024

    /** 读文本人设的结果 (请求码已由 handlePickResult 分流到这里) */
    private fun handlePersonaPickResult(resultCode: Int, data: Intent?) {
        if (resultCode != Activity.RESULT_OK || data?.data == null) {
            postToJs("__noriPersonaPickedRes", JSONObject().put("ok", false).put("message", "未选择文件").toString())
            return
        }
        val uri = data.data!!
        val name = runCatching {
            cr.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        }.getOrNull().orEmpty().ifBlank { "persona.txt" }
        // 边读边卡上限: 超了立刻停, 不把整个文件读进内存再说
        val buf = java.io.ByteArrayOutputStream()
        try {
            val ins = cr.openInputStream(uri) ?: throw RuntimeException("读不到文件内容")
            ins.use {
                val chunk = ByteArray(16 * 1024)
                while (true) {
                    val n = it.read(chunk)
                    if (n < 0) break
                    buf.write(chunk, 0, n)
                    if (buf.size() > personaMaxBytes) break
                }
            }
        } catch (e: Exception) {
            postToJs("__noriPersonaPickedRes", JSONObject().put("ok", false).put("message", e.message ?: "读取文件失败").toString())
            return
        }
        val bytes = buf.toByteArray()
        if (bytes.size > personaMaxBytes) {
            // 不报读到的字节数: 读是**卡着上限**停的, 那个数字不是文件的真实大小, 报出来只会让人困惑
            postToJs("__noriPersonaPickedRes", JSONObject().put("ok", false)
                .put("message", "文件太大（超过 200KB 上限）").toString())
            return
        }
        // 严格 UTF-8 解码 (REPORT 而不是替换成 U+FFFD): 二进制文件/GBK 文本在这里被挡住,
        // 而不是把一堆乱码当人设存下来 —— 那会让人完全看不出哪里错了。
        val text = try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                .decode(java.nio.ByteBuffer.wrap(bytes))
                .toString()
        } catch (e: Exception) {
            postToJs("__noriPersonaPickedRes", JSONObject().put("ok", false)
                .put("message", "这不是 UTF-8 文本文件（请在电脑上另存为 UTF-8 再导入）").toString())
            return
        }
        postToJs("__noriPersonaPickedRes", JSONObject()
            .put("ok", true)
            .put("name", name)
            .put("size", bytes.size)
            .put("text", text)
            .toString())
    }

    /** Diary backups have their own callback and size limit; never alter the persona file. */
    @android.webkit.JavascriptInterface
    fun pickDiaryBackup() {
        mainHandler.post {
            runCatching {
                val act = appContext as? Activity ?: throw IllegalStateException("请在主界面恢复日记")
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain", "application/octet-stream"))
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                act.startActivityForResult(intent, REQ_PICK_DIARY)
            }.onFailure {
                postToJs("__noriDiaryPickedRes", JSONObject().put("ok", false).put("message", it.message ?: "无法打开备份选择器").toString())
            }
        }
    }

    private fun handleDiaryPickResult(resultCode: Int, data: Intent?) {
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            postToJs("__noriDiaryPickedRes", JSONObject().put("ok", false).put("message", "未选择文件").toString())
            return
        }
        ioExecutor.execute {
            val response = runCatching {
                val bytes = ByteArrayOutputStream()
                cr.openInputStream(uri)?.use { input ->
                    val chunk = ByteArray(16 * 1024)
                    while (true) {
                        val count = input.read(chunk)
                        if (count < 0) break
                        if (bytes.size() + count > 10_000_000) throw IllegalArgumentException("备份过大，请选择10MB以内的日记备份")
                        bytes.write(chunk, 0, count)
                    }
                } ?: throw IllegalStateException("无法读取备份")
                val text = Charsets.UTF_8.newDecoder()
                    .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                    .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                    .decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString().removePrefix("\uFEFF")
                JSONObject().put("ok", true).put("content", text)
            }.getOrElse { JSONObject().put("ok", false).put("message", it.message ?: "备份读取失败") }
            postToJs("__noriDiaryPickedRes", response.toString())
        }
    }

    /** Save a user-previewed local canvas as a real PNG in the public Downloads directory. */
    @android.webkit.JavascriptInterface
    fun saveDiaryImage(name: String, dataUrl: String): String = synchronized(FILE_LOCK) {
        runCatching {
            if (!name.matches(Regex("nori-diary-[0-9-]+\\.png")) || !dataUrl.startsWith("data:image/png;base64,") || dataUrl.length > 12_000_000) return@synchronized "err:invalid"
            val bytes = Base64.decode(dataUrl.substringAfter(','), Base64.DEFAULT)
            val pngHeader = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
            if (bytes.size < 8 || !bytes.copyOfRange(0, 8).contentEquals(pngHeader)) return@synchronized "err:invalid"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                    put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
                    put(MediaStore.MediaColumns.RELATIVE_PATH, ownRelativePath())
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = cr.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
                    ?: return@synchronized "err:insert"
                try {
                    cr.openOutputStream(uri)?.use { it.write(bytes) } ?: throw IllegalStateException("无法写入图片")
                    if (cr.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null) < 1) throw IllegalStateException("图片未能完成保存")
                } catch (e: Exception) {
                    cr.delete(uri, null, null)
                    throw e
                }
            } else {
                if (!isStorageReady()) return@synchronized "err:perm"
                val dir = legacyDir().apply { mkdirs() }
                val target = File(dir, name)
                if (target.exists()) return@synchronized "err:exists"
                val tmp = File(dir, "$name.tmp")
                FileOutputStream(tmp).use { it.write(bytes); it.fd.sync() }
                if (!tmp.renameTo(target)) { tmp.delete(); return@synchronized "err:rename" }
            }
            "ok"
        }.getOrElse { "err:${it.message}" }
    }

    /** MainActivity.onActivityResult 转发到这里 */
    fun handlePickResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_PICK_POMO) { handlePomoPickResult(resultCode, data); return }
        if (requestCode == REQ_PICK_DIARY) {
            handleDiaryPickResult(resultCode, data)
            return
        }
        // 文本人设那条要**先**分流: 下面那句是「不是音频就返回」, 放在它后面永远轮不到
        if (requestCode == REQ_PICK_PERSONA) {
            handlePersonaPickResult(resultCode, data)
            return
        }
        if (requestCode == REQ_PICK_IMAGE) {
            finishImageResult(resultCode, data, false)
            return
        }
        if (requestCode == REQ_CAPTURE_IMAGE) {
            finishImageResult(resultCode, data, true)
            return
        }
        if (requestCode != REQ_PICK_VOICE) return
        if (resultCode != Activity.RESULT_OK || data?.data == null) {
            postToJs("__noriVoicePickedRes", JSONObject().put("ok", false).put("message", "未选择文件").toString())
            return
        }
        val uri = data.data!!
        val name = runCatching {
            cr.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        }.getOrNull().orEmpty().ifBlank { "voice_sample.audio" }
        val mime = cr.getType(uri) ?: "audio/mpeg"
        val size = runCatching { cr.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: 0L }.getOrDefault(0L)
        pickedVoiceUri = uri
        postToJs("__noriVoicePickedRes", JSONObject()
            .put("ok", true)
            .put("name", name)
            .put("mime", mime)
            .put("size", size)
            .toString())
    }

    private var pickedVoiceUri: Uri? = null

    /** 创建克隆音色: 上传音频 (getPolicy→OSS) → create_voice → 返回 voice_id */
    @android.webkit.JavascriptInterface
    fun createCloneVoice(apiKey: String, targetModel: String, prefix: String) {
        ioExecutor.execute {
            postToJs("__noriCloneCreateRes", createCloneVoiceSync(apiKey, targetModel, prefix))
        }
    }

    /** 一键克隆的参考音频下载地址（用户 2026-10-01 指定，音频不再打进包里） */
    private val presetVoiceUrl = "https://cb04914b.pinme.dev"

    /**
     * 一键克隆: 参考音频改为**联网下载**（2026-10-01 用户要求），包里不再内置音频。
     *
     * 为什么改：内置两份音频让 APK 多 2.4MB；而且"把一段来源不明的人声打包进对外发布的包里"
     * 有版权风险（见桌面《公开发布计划》第三节）。改成运行时下载 ⇒ 包更小、责任更清楚。
     *
     * 流程：下载（首次；之后走 filesDir 缓存）→ 规范成官方要求的 16-bit WAV →
     * 与手动克隆**完全同一套**上传/建音色流程（cloneFromBytes）。
     * 回调名 `__noriClonePresetRes`（与手动流程的 `__noriCloneCreateRes` 分开，免互相抢）。
     * ⚠ 那个地址在国内可能直连不了 —— 新手引导里已注明"下载音频与模型可能需要魔法"，失败时也会明确提示。
     */
    @android.webkit.JavascriptInterface
    fun createPresetCloneVoice(apiKey: String, targetModel: String, prefix: String) {
        ioExecutor.execute {
            val result = runCatching {
                cloneFromBytes(apiKey, targetModel, prefix, ensurePresetVoice())
            }.getOrElse { e ->
                JSONObject().put("ok", false)
                    .put("message", "参考音频下载失败：${e.message ?: "网络错误"}（国内可能需要代理/魔法）").toString()
            }
            postToJs("__noriClonePresetRes", result)
        }
    }

    /** 取参考音频：优先本地缓存，没有就下载。**下载并校验通过后才落盘**（避免半截文件被当成缓存）。 */
    internal fun cachePresetVoice() {
        ensurePresetVoice(requireCache = true)
    }

    private fun ensurePresetVoice(requireCache: Boolean = false): ByteArray = synchronized(ModelBridge.lockFor("preset-voice.wav")) {
        val f = java.io.File(appContext.filesDir, "preset-voice.wav")
        if (f.isFile && f.length() > 100 * 1024) {
            val cached = runCatching { f.readBytes() }.getOrNull()
            if (cached != null && isWav(cached)) return normalizeWav16(cached)
        }
        val conn = (java.net.URL(presetVoiceUrl).openConnection() as java.net.HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 20_000
            readTimeout = 90_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "NoriDroid")
        }
        val data = try {
            val code = conn.responseCode
            check(code in 200..299) { "HTTP $code" }
            conn.inputStream.use { readVoiceBytes(it) }
        } finally { conn.disconnect() }
        if (data.size <= 100 * 1024) throw IllegalStateException("文件太小（${data.size} 字节）")
        if (!isWav(data)) throw IllegalStateException("拿到的不是 WAV（服务端可能返回了网页）")
        val cached = runCatching {
            val part = java.io.File(f.parentFile, f.name + ".part")
            try {
                part.writeBytes(data)
                check(part.renameTo(f)) { "参考音频缓存失败" }
            } finally { part.delete() }
        }
        if (requireCache) cached.getOrThrow()
        return normalizeWav16(data)
    }

    private fun isWav(b: ByteArray): Boolean =
        b.size > 44 && String(b, 8, 4, Charsets.US_ASCII) == "WAVE" && b[0] == 0x52.toByte() && b[1] == 0x49.toByte() && b[2] == 0x46.toByte() && b[3] == 0x46.toByte()

    /**
     * 把 WAV 规范成官方要求的 16-bit PCM（声音复刻文档：Format = WAV (16-bit)）。
     * 只做**位深**转换：不重采样、不混声道、不动电平 —— 之前实测"动得越多克隆效果越差"。
     * 已经是 16-bit、或结构不认识、或 fmt≠1(PCM) 的，一律原样返回（交给接口判断，不在这里瞎猜）。
     */
    private fun normalizeWav16(src: ByteArray): ByteArray {
        return runCatching {
            if (src.size < 44) return src
            var p = 12
            var fmtOff = -1; var fmtLen = 0; var dataOff = -1; var dataLen = 0
            while (p + 8 <= src.size) {
                val id = String(src, p, 4, Charsets.US_ASCII)
                val len = le32(src, p + 4)
                val body = p + 8
                if (id == "fmt ") { fmtOff = body; fmtLen = len }
                if (id == "data") { dataOff = body; dataLen = minOf(len, src.size - body) }
                if (len < 0) return src
                p = body + len + (len and 1)
            }
            if (fmtOff < 0 || dataOff < 0 || fmtLen < 16 || dataLen <= 0) return src
            val format = le16(src, fmtOff)
            val channels = le16(src, fmtOff + 2)
            val sampleRate = le32(src, fmtOff + 4)
            val bits = le16(src, fmtOff + 14)
            /* WAVE_FORMAT_EXTENSIBLE(0xFFFE) 的真实格式藏在扩展区 SubFormat GUID 的头两个字节里。
               实测用户托管的那份就是这种（24bit 扩展头）—— 只认 fmt==1 会导致"该转的没转"，
               于是 24bit 原样上传、规格不符。这里把扩展格式还原出来再判断。 */
            val realFormat = if (format == 0xFFFE && fmtLen >= 40) le16(src, fmtOff + 24) else format
            if (realFormat != 1 || bits != 24 || channels < 1 || sampleRate <= 0) return src
            val frames = dataLen / (channels * 3)
            if (frames <= 0) return src
            val dataBytes = frames * channels * 2
            val out = ByteArray(44 + dataBytes)
            "RIFF".toByteArray().copyInto(out, 0)
            putLe32(out, 4, 36 + dataBytes)
            "WAVE".toByteArray().copyInto(out, 8)
            "fmt ".toByteArray().copyInto(out, 12)
            putLe32(out, 16, 16)
            putLe16(out, 20, 1)
            putLe16(out, 22, channels)
            putLe32(out, 24, sampleRate)
            putLe32(out, 28, sampleRate * channels * 2)
            putLe16(out, 32, channels * 2)
            putLe16(out, 34, 16)
            "data".toByteArray().copyInto(out, 36)
            putLe32(out, 40, dataBytes)
            var si = dataOff
            var di = 44
            for (i in 0 until frames * channels) {
                out[di] = src[si + 1]          // 24bit 小端 → 取高 16 位（等于 /256，符号不变）
                out[di + 1] = src[si + 2]
                si += 3; di += 2
            }
            out
        }.getOrDefault(src)
    }

    private fun le16(b: ByteArray, o: Int): Int = (b[o].toInt() and 0xff) or ((b[o + 1].toInt() and 0xff) shl 8)
    private fun le32(b: ByteArray, o: Int): Int =
        (b[o].toInt() and 0xff) or ((b[o + 1].toInt() and 0xff) shl 8) or
            ((b[o + 2].toInt() and 0xff) shl 16) or ((b[o + 3].toInt() and 0xff) shl 24)
    private fun putLe16(b: ByteArray, o: Int, v: Int) {
        b[o] = (v and 0xff).toByte(); b[o + 1] = ((v shr 8) and 0xff).toByte()
    }
    private fun putLe32(b: ByteArray, o: Int, v: Int) {
        b[o] = (v and 0xff).toByte(); b[o + 1] = ((v shr 8) and 0xff).toByte()
        b[o + 2] = ((v shr 16) and 0xff).toByte(); b[o + 3] = ((v shr 24) and 0xff).toByte()
    }

    /** 打开外部链接（新手引导里的 Steam 愿望单等）。只放行 http/https，避免被页面里的怪 URL 拿去启动别的组件 */
    @android.webkit.JavascriptInterface
    fun openExternal(url: String) {
        val u = url.trim()
        if (!u.startsWith("http://") && !u.startsWith("https://")) return
        mainHandler.post {
            runCatching {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(u)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                appContext.startActivity(intent)
            }
        }
    }

    private fun readVoiceBytes(input: java.io.InputStream): ByteArray {
        val buffer = ByteArray(8192)
        val output = java.io.ByteArrayOutputStream()
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            require(output.size() + n <= 10 * 1024 * 1024) { "音频文件超过 10MB 限制" }
            output.write(buffer, 0, n)
        }
        require(output.size() > 0) { "音频文件为空" }
        return output.toByteArray()
    }

    // 千问 4 的复刻和审核使用同一北京工作空间，参考音频直接作为 Data URI 提交。
    @android.webkit.JavascriptInterface
    fun createQwen4Voice(baseUrl: String, apiKey: String, prefix: String, preset: Boolean) {
        val uri = pickedVoiceUri
        ioExecutor.execute {
            val result = runCatching {
                val endpoint = ServiceEndpoint.qwenEnrollment(baseUrl)
                require(prefix.matches(Regex("[a-zA-Z0-9]{1,10}"))) { "音色前缀限 1 到 10 位字母或数字" }
                val bytes = if (preset) ensurePresetVoice() else {
                    requireNotNull(uri) { "请先选择音频文件" }
                    cr.openInputStream(uri)?.use { readVoiceBytes(it) } ?: error("无法读取音频文件")
                }
                val encoded = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
                val input = JSONObject().put("action", "create_voice").put("target_model", "qwen-audio-4-tts")
                    .put("prefix", prefix).put("audio", "data:${mimeOf(bytes)};base64,$encoded")
                val body = JSONObject().put("model", "voice-enrollment").put("input", input).toString()
                val conn = open(endpoint, "POST", apiKey, "application/json", body)
                val id = try {
                    check(conn.responseCode in 200..299) { "千问 4 复刻失败 HTTP ${conn.responseCode}，请检查北京工作空间、权限和音频格式" }
                    JSONObject(conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) })
                        .optJSONObject("output")?.opt("voice_id") as? String
                } finally { conn.disconnect() }
                check(!id.isNullOrBlank()) { "创建响应缺少音色 ID" }
                JSONObject().put("ok", true).put("voice_id", id).toString()
            }.getOrElse { JSONObject().put("ok", false).put("message", it.message ?: "音色创建失败").toString() }
            postToJs(if (preset) "__noriClonePresetRes" else "__noriCloneCreateRes", result)
        }
    }

    @android.webkit.JavascriptInterface
    fun queryQwen4Voice(baseUrl: String, apiKey: String, voiceId: String) {
        ioExecutor.execute {
            postToJs("__noriCloneQueryRes", queryCloneVoiceSync(apiKey, voiceId, baseUrl))
        }
    }

    private fun createCloneVoiceSync(apiKey: String, targetModel: String, prefix: String): String {
        return runCatching {
            val uri = pickedVoiceUri
            if (uri == null) return@runCatching JSONObject().put("ok", false).put("message", "请先选择音频文件").toString()
            val bytes = cr.openInputStream(uri)?.use { it.readBytes() } ?: return@runCatching JSONObject().put("ok", false).put("message", "读取音频文件失败").toString()
            if (bytes.isEmpty()) return@runCatching JSONObject().put("ok", false).put("message", "音频文件为空").toString()
            cloneFromBytes(apiKey, targetModel, prefix, bytes)
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "创建克隆音色失败").toString()
        }
    }

    /** 上传 + 建音色的公共部分：手动选文件与"一键克隆（内置音频）"都走这里 */
    private fun cloneFromBytes(apiKey: String, targetModel: String, prefix: String, bytes: ByteArray): String {
        return runCatching {
            if (bytes.size > 10 * 1024 * 1024) return@runCatching JSONObject().put("ok", false).put("message", "音频文件超过 10MB 限制").toString()
            val mdl = targetModel.ifBlank { "cosyvoice-v3.5-flash" }
            val pfx = prefix.ifBlank { "nori" }.replace(Regex("[^a-zA-Z0-9]"), "").take(10)
            if (pfx.isEmpty()) return@runCatching JSONObject().put("ok", false).put("message", "音色前缀只能包含字母和数字").toString()

            // 1. 获取上传凭证
            val policyUrl = "https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=" + URLEncoder.encode(mdl, "UTF-8")
            val policyConn = open(policyUrl, "GET", apiKey, null, null)
            val policyBody = policyConn.readBody()
            val policyData = JSONObject(policyBody).optJSONObject("data")
                ?: return@runCatching JSONObject().put("ok", false).put("message", "获取上传凭证失败: ${policyBody.take(300)}").toString()
            val uploadHost = policyData.optString("upload_host", "")
            val uploadDir = policyData.optString("upload_dir", "")
            if (uploadHost.isBlank() || uploadDir.isBlank()) return@runCatching JSONObject().put("ok", false).put("message", "上传凭证不完整").toString()

            // 2. 上传到 OSS (multipart/form-data)
            val key = "$uploadDir/${System.currentTimeMillis()}.${extOf(mimeOf(bytes))}"
            val boundary = "----NoriClone${System.currentTimeMillis()}"
            val uploadConn = (URL(uploadHost).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 30_000
                readTimeout = 60_000
                doOutput = true
                setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            }
            val out = uploadConn.outputStream
            fun formField(name: String, value: String) {
                out.write("--$boundary\r\n".toByteArray())
                out.write("Content-Disposition: form-data; name=\"$name\"\r\n\r\n".toByteArray())
                out.write(value.toByteArray())
                out.write("\r\n".toByteArray())
            }
            formField("OSSAccessKeyId", policyData.optString("oss_access_key_id", ""))
            formField("Signature", policyData.optString("signature", ""))
            formField("policy", policyData.optString("policy", ""))
            formField("key", key)
            formField("x-oss-object-acl", policyData.optString("x_oss_object_acl", ""))
            formField("x-oss-forbid-overwrite", policyData.optString("x_oss_forbid_overwrite", ""))
            formField("success_action_status", "200")
            out.write("--$boundary\r\n".toByteArray())
            out.write("Content-Disposition: form-data; name=\"file\"; filename=\"${key.substringAfterLast('/')}\"\r\n".toByteArray())
            out.write("Content-Type: ${mimeOf(bytes)}\r\n\r\n".toByteArray())
            out.write(bytes)
            out.write("\r\n--$boundary--\r\n".toByteArray())
            out.flush()
            out.close()
            val upCode = uploadConn.responseCode
            val upBody = runCatching { uploadConn.inputStream?.use { it.readBytes().toString(Charsets.UTF_8) } }.getOrElse { "" }
            uploadConn.disconnect()
            if (upCode !in 200..299) return@runCatching JSONObject().put("ok", false).put("message", "上传音频失败 HTTP $upCode $upBody".take(300)).toString()

            // 3. 创建克隆音色 (oss:// 需要 X-DashScope-OssResourceResolve: enable)
            val req = JSONObject()
                .put("model", "voice-enrollment")
                .put("input", JSONObject()
                    .put("action", "create_voice")
                    .put("target_model", mdl)
                    .put("prefix", pfx)
                    .put("url", "oss://$key"))
            val headers = mapOf("X-DashScope-OssResourceResolve" to "enable")
            val conn = open("https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization", "POST", apiKey, "application/json", req.toString(), headers)
            val code = conn.responseCode
            val body = runCatching {
                if (code in 200..299) conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
                else conn.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) }.orEmpty()
            }.getOrElse { "" }
            conn.disconnect()
            if (code !in 200..299) return@runCatching JSONObject().put("ok", false).put("message", "创建克隆音色失败 HTTP $code ${body.take(300)}").toString()
            val voiceId = JSONObject(body).optJSONObject("output")?.optString("voice_id", "").orEmpty()
            if (voiceId.isBlank()) return@runCatching JSONObject().put("ok", false).put("message", "创建响应缺少 voice_id: ${body.take(300)}").toString()
            JSONObject().put("ok", true).put("voice_id", voiceId).toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "创建克隆音色失败").toString()
        }
    }

    /** 查询克隆音色状态 (DEPLOYING/OK/UNDEPLOYED) */
    @android.webkit.JavascriptInterface
    fun queryCloneVoice(apiKey: String, voiceId: String) {
        ioExecutor.execute {
            postToJs("__noriCloneQueryRes", queryCloneVoiceSync(apiKey, voiceId))
        }
    }

    private fun queryCloneVoiceSync(apiKey: String, voiceId: String, baseUrl: String = "https://dashscope.aliyuncs.com"): String {
        return runCatching {
            val req = JSONObject()
                .put("model", "voice-enrollment")
                .put("input", JSONObject().put("action", "query_voice").put("voice_id", voiceId))
            val conn = open(ServiceEndpoint.qwenEnrollment(baseUrl), "POST", apiKey, "application/json", req.toString())
            val code = conn.responseCode
            val body = runCatching {
                if (code in 200..299) conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
                else conn.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) }.orEmpty()
            }.getOrElse { "" }
            conn.disconnect()
            if (code !in 200..299) return@runCatching JSONObject().put("ok", false).put("message", "HTTP $code ${body.take(200)}").toString()
            val out = JSONObject(body).optJSONObject("output")
            JSONObject()
                .put("ok", true)
                .put("status", out?.optString("status", "").orEmpty())
                .put("target_model", out?.optString("target_model", "").orEmpty())
                .toString()
        }.getOrElse { e ->
            JSONObject().put("ok", false).put("message", e.message ?: "查询克隆音色失败").toString()
        }
    }

    private fun mimeOf(bytes: ByteArray): String = when {
        bytes.size >= 4 && bytes[0] == 0x52.toByte() && bytes[1] == 0x49.toByte() && bytes[2] == 0x46.toByte() && bytes[3] == 0x46.toByte() -> "audio/wav"
        bytes.size >= 4 && bytes[0] == 0x4f.toByte() && bytes[1] == 0x67.toByte() && bytes[2] == 0x67.toByte() && bytes[3] == 0x53.toByte() -> "audio/ogg"
        bytes.size >= 8 && String(bytes, 4, 4, Charsets.US_ASCII) == "ftyp" -> "audio/mp4"
        bytes.size >= 4 && bytes[0] == 0x66.toByte() && bytes[1] == 0x74.toByte() && bytes[2] == 0x79.toByte() && bytes[3] == 0x70.toByte() -> "audio/mp4"
        bytes.size >= 3 && bytes[0] == 0x49.toByte() && bytes[1] == 0x44.toByte() && bytes[2] == 0x33.toByte() -> "audio/mpeg"
        bytes.size >= 2 && bytes[0] == 0xff.toByte() && (bytes[1].toInt() and 0xe0) == 0xe0 -> "audio/mpeg"
        else -> "audio/mpeg"
    }

    private fun extOf(mime: String): String = when (mime) {
        "audio/wav" -> "wav"
        "audio/ogg" -> "ogg"
        "audio/mp4" -> "m4a"
        else -> "mp3"
    }

    /** 下载完整音频 (CosyVoice 非流式响应给的是临时 URL) */
    private fun downloadBytes(url: String): ByteArray? {
        return runCatching {
            val conn = open(url, "GET", "", null, null)
            try {
                if (conn.responseCode in 200..299) conn.inputStream.use { it.readBytes() } else null
            } finally {
                conn.disconnect()
            }
        }.getOrNull()
    }

    /* ---------------- 背景音乐资源: 远程下载 + 解压 + 本地状态 ----------------
     * APK 不打包音频; 首次开启/打开 App 时从 BGM_URL 拉取 zip, 解压到应用私有目录
     * (filesDir/bgm, 覆盖升级保留). 播放由 WebViewAssetLoader 的 /bgm-local/ 路径
     * 处理器 (BgmPathHandler) 直接从该目录供流. */

    private val bgmDir: File get() = File(appContext.filesDir, "bgm")

    private fun bgmExpectedFiles(): List<String> =
        listOf("bgm_memory.mp3", "bgm1.m4a", "nori_daily_manifold.mp3")

    private fun bgmAllReady(): Boolean =
        bgmExpectedFiles().all { val f = File(bgmDir, it); f.isFile && f.length() > 0L }

    private fun postBgm(fn: String, json: String) {
        mainHandler.post {
            runCatching {
                webView?.evaluateJavascript("window.$fn && window.$fn(${JSONObject.quote(json)})", null)
            }
        }
    }

    /** 查询背景音乐资源状态 (JSON: ready / missing[]) */
    @android.webkit.JavascriptInterface
    fun bgmStatus(): String {
        return runCatching {
            val missing = bgmExpectedFiles().filter { !(File(bgmDir, it).isFile && File(bgmDir, it).length() > 0L) }
            JSONObject()
                .put("ready", missing.isEmpty())
                .put("missing", JSONArray(missing))
                .toString()
        }.getOrElse {
            JSONObject().put("ready", false).put("missing", JSONArray(bgmExpectedFiles())).toString()
        }
    }

    /** 触发下载 (异步; 进度/结果经 window.__noriBgmRes 回调: stage = progress/done/error) */
    @android.webkit.JavascriptInterface
    fun bgmDownload(): String {
        if (!BGM_DOWNLOADING.compareAndSet(false, true)) return "err:busy"
        ioExecutor.execute {
            var lastErr: Exception? = null
            var ok = false
            // 主链接直出 zip; 兜底再试一次 <url>/bgm.zip
            for (url in listOf(BGM_URL, "$BGM_URL/bgm.zip")) {
                try {
                    downloadAndInstallBgm(url)
                    ok = true
                    break
                } catch (e: Exception) {
                    lastErr = e
                }
            }
            BGM_DOWNLOADING.set(false)
            if (ok) {
                postBgm("__noriBgmRes", JSONObject().put("stage", "done").put("ready", true).toString())
            } else {
                postBgm(
                    "__noriBgmRes",
                    JSONObject().put("stage", "error").put("message", lastErr?.message ?: "下载失败").toString()
                )
            }
        }
        return "ok"
    }

    private fun downloadAndInstallBgm(url: String) {
        bgmDir.mkdirs()
        val tmpZip = File(appContext.cacheDir, "bgm_pack.zip")
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
        }
        try {
            if (conn.responseCode !in 200..299) throw RuntimeException("下载失败: HTTP ${conn.responseCode}")
            val total = conn.contentLengthLong
            conn.inputStream.use { input ->
                FileOutputStream(tmpZip).use { out ->
                    val buf = ByteArray(64 * 1024)
                    var read = 0L
                    var lastPct = -5
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        read += n
                        if (total > 0) {
                            val pct = (read * 100 / total).toInt()
                            if (pct >= lastPct + 5) {
                                lastPct = pct
                                postBgm("__noriBgmRes", JSONObject().put("stage", "progress").put("pct", pct).toString())
                            }
                        }
                    }
                    out.flush()
                }
            }
            // 校验 zip 魔数 (PK), 防止把错误页存成音频包
            java.io.RandomAccessFile(tmpZip, "r").use { raf ->
                val head = ByteArray(2)
                raf.readFully(head)
                if (head[0] != 'P'.code.toByte() || head[1] != 'K'.code.toByte()) {
                    throw RuntimeException("下载内容不是有效的资源包")
                }
            }
            // 解压: 仅取音频条目, 文件名清洗 (与 ModelBridge 同一手法)
            ZipInputStream(tmpZip.inputStream().buffered()).use { zip ->
                var e = zip.nextEntry
                while (e != null) {
                    if (!e.isDirectory) {
                        val name = e.name.substringAfterLast('/').replace(Regex("[^A-Za-z0-9._-]"), "_")
                        if (name.endsWith(".mp3") || name.endsWith(".m4a")) {
                            FileOutputStream(File(bgmDir, name)).use { o -> zip.copyTo(o) }
                        }
                    }
                    zip.closeEntry()
                    e = zip.nextEntry
                }
            }
            if (!bgmAllReady()) throw RuntimeException("资源包内缺少预期音频文件")
        } finally {
            conn.disconnect()
            tmpZip.delete()
        }
    }

    /* ---------------- 按键/番茄钟音效: 远程下载 + 本地供流 ----------------
     * APK **不再打包** assets/sfx (2026-10-02 起): 合成版用户听了觉得差, 原版改成联网下载,
     * 于是包更小、也不再把音效素材分发给公众. 5 个原版 m4a 逐个下到应用私有目录
     * (filesDir/sfx, 覆盖升级保留), 播放由 WebViewAssetLoader 的 /sfx-local/ 路径处理器
     * 供流 —— 与背景音乐的 /bgm-local/ 是**同一套**(同一个 BgmPathHandler, 只是 root 不同).
     *
     * ⚠ 下载源的坑: **文件名写错也返回 HTTP 200** —— 实测 /NOPE.m4a 回 200 + 251KB 的 HTML
     * 首页(Content-Type: text/html). 所以每个文件三条校验一起过才算成功:
     *   ① HTTP 200 ② Content-Type 含 audio 或 video/mp4 ③ 大小 > 500B 且 ≈ 期望值 ±5%
     * 落盘前再看一眼二进制头(ftyp 在偏移 4). 内容不对就当这个文件失败 ——
     * **绝不能把 HTML 存成音效**(存下来只会变成"点了没声"这种最难查的毛病).
     */

    private val sfxDir: File get() = File(appContext.filesDir, "sfx")

    /** 文件名 → 期望字节数 (下载源上的原版大小, 用于 ±5% 校验) */
    private fun sfxExpected(): Map<String, Long> = linkedMapOf(
        "button_click.m4a" to 2113L,
        "start.m4a" to 19571L,
        "complete.m4a" to 25127L,
        "return.m4a" to 3824L,
        "abandon.m4a" to 6394L
    )

    /** 单个音效是否已就绪: 存在 + 不是空壳 + 大小与期望值相符 (±5%) */
    private fun sfxFileOk(f: File, expect: Long): Boolean =
        f.isFile && f.length() > 500L && kotlin.math.abs(f.length() - expect) <= expect / 20

    private fun sfxMissing(): List<String> =
        sfxExpected().filter { (name, expect) -> !sfxFileOk(File(sfxDir, name), expect) }.keys.toList()

    /** 音效资源状态 (JSON: ready / done / total / missing[]) —— 前端据此决定"能不能放"与设置页显示 */
    @android.webkit.JavascriptInterface
    fun sfxStatus(): String {
        return runCatching {
            val missing = sfxMissing()
            JSONObject()
                .put("ready", missing.isEmpty())
                .put("done", sfxExpected().size - missing.size)
                .put("total", sfxExpected().size)
                .put("missing", JSONArray(missing))
                .toString()
        }.getOrElse {
            JSONObject()
                .put("ready", false)
                .put("done", 0)
                .put("total", sfxExpected().size)
                .put("missing", JSONArray(sfxExpected().keys.toList()))
                .toString()
        }
    }

    /** 音效是否全部就绪 (Boolean 版) */
    @android.webkit.JavascriptInterface
    fun sfxReady(): Boolean = sfxMissing().isEmpty()

    /**
     * 下载 5 个音效 (异步, 结束后回调 window.__noriSfxDownloadRes: ok/total/done/failed[]).
     * - 已存在且大小合理的文件**跳过** (重复点「下载音效」不该重复下载)
     * - **个别失败不影响其它**: 逐个下、逐个校验, 失败的只把文件名记进 failed
     * @return "ok" / "err:busy"(已有下载在跑)
     */
    @android.webkit.JavascriptInterface
    fun downloadSfx(): String {
        if (!SFX_DOWNLOADING.compareAndSet(false, true)) return "err:busy"
        ioExecutor.execute {
            val failed = JSONArray()
            var done = 0
            runCatching { sfxDir.mkdirs() }
            for ((name, expect) in sfxExpected()) {
                val target = File(sfxDir, name)
                if (sfxFileOk(target, expect)) {
                    done += 1
                    continue
                }
                target.delete()   // 半截文件 / 上一次落盘的 HTML 首页, 一律先清掉
                if (downloadOneSfx(name, expect, target)) done += 1 else failed.put(name)
            }
            SFX_DOWNLOADING.set(false)
            postToJs(
                "__noriSfxDownloadRes",
                JSONObject()
                    .put("ok", failed.length() == 0)
                    .put("total", sfxExpected().size)
                    .put("done", done)
                    .put("failed", failed)
                    .toString()
            )
        }
        return "ok"
    }

    /** 下载 + 校验**单个**音效 (校验不过返回 false, 目标文件保持不存在) */
    private fun downloadOneSfx(name: String, expect: Long, target: File): Boolean {
        val tmp = File(appContext.cacheDir, "sfx_dl_$name")
        tmp.delete()
        val conn = (URL("$SFX_BASE/$name").openConnection() as HttpURLConnection).apply {
            connectTimeout = 20_000
            readTimeout = 60_000
            instanceFollowRedirects = true
        }
        return try {
            val verified = runCatching { fetchSfx(conn, expect, tmp) }.getOrDefault(false)
            if (!verified) false
            // cache 与 files 同属应用私有目录 (同一分区), rename 一般直接成功; 万一不行再拷一次
            else tmp.renameTo(target) ||
                runCatching { tmp.copyTo(target, overwrite = true); true }.getOrDefault(false)
        } finally {
            conn.disconnect()
            tmp.delete()
        }
    }

    /** 读响应 → 落临时文件 → 校验 (HTTP/类型/大小/魔数)。任何一条不过都返回 false */
    private fun fetchSfx(conn: HttpURLConnection, expect: Long, tmp: File): Boolean {
        if (conn.responseCode !in 200..299) return false
        // ⚠ 名字写错时是 200 + text/html, 类型这一条必须查
        val ctype = conn.contentType.orEmpty().lowercase()
        if (!ctype.contains("audio") && !ctype.contains("video/mp4")) return false
        conn.inputStream.use { input -> FileOutputStream(tmp).use { out -> input.copyTo(out, 64 * 1024) } }
        val size = tmp.length()
        if (size <= 500L) return false
        if (kotlin.math.abs(size - expect) > expect / 20) return false
        // 二进制头: m4a 的 ftyp 盒在偏移 4 (在前 12 字节的 4..8 位置里找)
        val head = ByteArray(12)
        val read = java.io.RandomAccessFile(tmp, "r").use { raf -> raf.read(head) }
        if (read < 8) return false
        for (i in 4..8) {
            if (i + 3 >= head.size) break
            if (head[i] == 'f'.code.toByte() && head[i + 1] == 't'.code.toByte() &&
                head[i + 2] == 'y'.code.toByte() && head[i + 3] == 'p'.code.toByte()
            ) return true
        }
        return false
    }

    companion object {
        private const val TAG = "ChatBridge"

        /** 原生桥实例间共享，含主界面、悬浮窗和气泡窗口。 */
        private val FILE_LOCK = Any()
        private const val MEMORY_FILE = "memory.txt"
        private const val SETTINGS_FILE = "settings.json"
        private const val KEY_ALIAS = "nori_settings_key"
        private val SENSITIVE_SETTINGS = arrayOf("apiKey", "ttsApiKey", "cosyApiKey")
        private const val REQ_PICK_VOICE = 2001
        private const val REQ_PICK_IMAGE = 2002
        private const val REQ_CAPTURE_IMAGE = 2003
        /** 选文本人设的请求码 (0x9A72 = 39538, 与上面的音频选择器离得够远, 不会撞) */
        private const val REQ_PICK_PERSONA = 0x9A72
        private const val REQ_PICK_DIARY = 0x9A73
        private const val REQ_PICK_POMO = 0x9A74
        private const val BGM_URL = "https://add5ddd5.pinme.dev"
        /** 音效下载源: 5 个原版 m4a 就在根目录 (文件名写错也回 200, 见上面校验) */
        private const val SFX_BASE = "https://59f06f75.pinme.dev"
        /** 音效下载互斥锁: static = 跨 ChatBridge 实例生效 (与 BGM_DOWNLOADING 同理) */
        internal val SFX_DOWNLOADING = AtomicBoolean(false)
        /** 下载互斥锁: static = 跨 ChatBridge 实例生效 (Activity 重建后旧下载线程仍在跑,
         *  防止新旧两个线程同时写同一个临时文件) */
        internal val BGM_DOWNLOADING = AtomicBoolean(false)
    }
}

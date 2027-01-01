package com.noridroid

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.SurfaceTexture
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.*
import android.util.Base64
import android.util.DisplayMetrics
import android.view.Display
import android.view.Surface
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicLong

/** A single system grant, owned by one UI and one capture scope. No network or disk I/O. */
@RequiresApi(34)
class LookService : Service() {
    companion object {
        private const val CHANNEL = "nori-visible-sharing"
        private const val NOTIFICATION = 4582
        private val epoch = AtomicLong()
        @Volatile private var instance: LookService? = null
        @Volatile private var state = "idle"
        private var preview: String? = null
        private var error = ""

        private var owner: Any? = null // opaque token, never hold an Activity
        private var bubbleOwner = false

        @Synchronized fun status(token: Any) = if (owner === token) state else "idle"
        @Synchronized fun version(token: Any) = if (owner === token) version() else ""
        @Synchronized fun isBubble(lease: String) = bubbleOwner && state == "active" && lease == version()

        private fun version(): String = epoch.get().toString()

        @Synchronized fun begin(token: Any, bubble: Boolean): Long? {
            if (state != "idle" || instance != null) return null
            val lease = epoch.incrementAndGet()
            owner = token
            bubbleOwner = bubble
            state = "asking"
            error = ""
            preview = null
            return lease
        }

        @Synchronized fun end(token: Any, reason: String = "") {
            if (owner !== token) return
            epoch.incrementAndGet()
            state = "idle"
            preview = null
            error = reason
            instance?.let { service -> service.main.post { service.finishCapture() } }
        }

        @Synchronized fun request(token: Any, done: (() -> Unit)? = null) {
            val service = instance
            if (owner !== token || service == null || state != "active") { done?.invoke(); return }
            // The bubble is already hidden on the main thread. Install its restore callback
            // before a system stop can clear the service handler's queued work.
            if (Looper.myLooper() == Looper.getMainLooper()) service.requestFrame(done)
            else service.main.post { if (instance === service && !service.stopped) service.requestFrame() }
        }

        /** Check again just before dispatching any queued network request for this grant. */
        fun valid(lease: String): Boolean {
            val service = instance ?: return false
            if (state != "active" || lease != service.lease.toString() || lease != version()) return false
            if (!service.allowed()) {
                service.main.post { service.finishCapture("屏幕、通知或共享范围已变化，请重新选择") }
                return false
            }
            return instance === service && !service.stopped && state == "active" && lease == version()
        }

        internal fun onRelease(lease: String, listener: (() -> Unit)?) {
            instance?.takeIf { it.lease.toString() == lease && !it.stopped }?.releasePointer = listener
        }

        internal fun target(lease: String, owner: FloatingBounds): LookTarget? {
            val service = instance ?: return null
            if (!valid(lease)) return null
            val screen = service.screen ?: return null
            val (w, h) = service.dimensions ?: return null
            return LookTarget(lease, screen, owner, screen.split(owner, w, h) ?: return null)
        }

        @Synchronized fun consume(token: Any): Pair<String, String>? {
            if (owner !== token) return null
            val data = preview ?: return null
            preview = null
            val version = version()
            return if (valid(version)) data to version else null
        }

        @Synchronized fun takeError(token: Any): String = if (owner !== token) "" else error.also { error = "" }

        fun canNotify(context: Context, create: Boolean = false): Boolean = runCatching {
            val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
            if (create) manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "看这里 · 共享中", NotificationManager.IMPORTANCE_LOW))
            val channel = requireNotNull(manager.getNotificationChannel(CHANNEL))
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED &&
                manager.areNotificationsEnabled() && channel.importance > NotificationManager.IMPORTANCE_NONE &&
                channel.group?.let { manager.getNotificationChannelGroup(it)?.isBlocked } != true
        }.getOrDefault(false)
    }

    private val main = Handler(Looper.getMainLooper())
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var bootstrapTexture: SurfaceTexture? = null
    private var bootstrap: Surface? = null
    private var reader: ImageReader? = null
    private var frames: HandlerThread? = null
    @Volatile private var dimensions: Pair<Int, Int>? = null
    private var releasePointer: (() -> Unit)? = null
    private var bubble = false
    private var frameDone: (() -> Unit)? = null
    private var visible = false
    private var listening = false
    private var screen: LookScreen? = null
    private var deadline = 0L
    private var lease = -1L
    @Volatile private var stopped = false
    private val wanted = AtomicLong()
    private val lock = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = finishCapture("锁屏后共享已结束")
    }
    private val callback = object : MediaProjection.Callback() {
        override fun onStop() = finishCapture("系统已停止共享")
        override fun onCapturedContentVisibilityChanged(isVisible: Boolean) {
            if (!isVisible) return finishCapture("共享应用已不可见，请重新选择")
            visible = true
            attachIfReady()
        }
        override fun onCapturedContentResize(width: Int, height: Int) {
            if (stopped) return
            if (bubble) {
                if (screen?.matchesDisplay(width, height) != true) finishCapture("共享范围已变，请重新选择")
                return
            }
            if (screen?.permits(width, height) != true) {
                return finishCapture("不接受整个屏幕或范围不明的共享。请分屏选择单个应用，或改用选图。")
            }
            if (dimensions != null && dimensions != (width to height)) {
                return finishCapture("共享尺寸已变，请重新选择")
            }
            dimensions = width to height
            attachIfReady()
        }
    }

    @Suppress("DEPRECATION")
    private fun currentScreen(): LookScreen {
        val manager = requireNotNull(getSystemService(DisplayManager::class.java))
        val current = requireNotNull(manager.getDisplay(Display.DEFAULT_DISPLAY))
        val metrics = DisplayMetrics()
        current.getRealMetrics(metrics)
        return LookScreen(metrics.widthPixels, metrics.heightPixels, current.rotation, metrics.densityDpi)
    }
    private fun allowed(): Boolean = runCatching {
        !stopped && epoch.get() == lease && SystemClock.elapsedRealtime() < deadline &&
            requireNotNull(getSystemService(PowerManager::class.java)).isInteractive &&
            !requireNotNull(getSystemService(KeyguardManager::class.java)).isKeyguardLocked &&
            screen == currentScreen() && canNotify(this)
    }.getOrDefault(false)

    private val monitor = object : Runnable {
        override fun run() {
            if (!allowed()) return finishCapture("共享已超时或屏幕和通知状态已变化")
            main.postDelayed(this, 1000)
        }
    }

    override fun onBind(intent: Intent?) = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val requested = intent?.getLongExtra("lease", -1L) ?: -1L
        when {
            intent?.action == "start" && requested == epoch.get() && state == "asking" && instance == null -> {
                runCatching { startCapture(intent, requested) }
                    .onFailure { finishCapture("共享未能开始，请改用选图") }
            }
            requested == lease && instance === this && intent?.action == "stop" -> finishCapture()
            requested == lease && instance === this && !bubble && intent?.action == "sample" -> requestFrame()
            instance !== this -> stopSelfResult(startId)
        }
        return START_NOT_STICKY
    }

    private fun startCapture(intent: Intent, id: Long) {
        synchronized(Companion) {
            require(!stopped && instance == null && state == "asking" && id == epoch.get())
            bubble = bubbleOwner
            lease = id
            instance = this
        }
        deadline = SystemClock.elapsedRealtime() + 120_000L
        screen = currentScreen()
        require(allowed())
        fun control(action: String) = PendingIntent.getService(this, id.toInt(),
            Intent(this, LookService::class.java).setAction(action).putExtra("lease", id), PendingIntent.FLAG_IMMUTABLE)
        val notice = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_stat_nori)
            .setContentTitle(if (bubble) "Nori · 正在共享整个屏幕" else "Nori · 共享系统选定范围")
            .setContentText("仅按需预览，2 分钟后结束")
            .setOngoing(true).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .apply { if (!bubble) addAction(0, "看现在", control("sample")) }
            .addAction(0, "停止共享", control("stop")).build()
        startForeground(NOTIFICATION, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        val grant = requireNotNull(intent.getParcelableExtra("grant", Intent::class.java))
        val manager = requireNotNull(getSystemService(MediaProjectionManager::class.java))
        val session = requireNotNull(manager.getMediaProjection(Activity.RESULT_OK, grant))
        projection = session
        session.registerCallback(callback, main)
        val bounds = requireNotNull(screen)
        registerReceiver(lock, IntentFilter(Intent.ACTION_SCREEN_OFF), RECEIVER_NOT_EXPORTED)
        listening = true
        main.post(monitor)
        main.postDelayed({ finishCapture("2 分钟共享已结束") }, 120_000)
        if (bubble) {
            // Explicit default-display consent. Keep the display off between user requests.
            val (w, h) = bounds.scaled(bounds.width, bounds.height, bubble = true)
            display = requireNotNull(session.createVirtualDisplay("NoriBubbleLook", w, h, bounds.density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, null, null, main))
            synchronized(Companion) {
                require(id == epoch.get() && instance === this)
                state = "active"
            }
            return
        }
        // A null surface keeps a virtual display off and may suppress the initial callbacks.
        // Use an unsampled one-pixel sink until Android confirms size and visibility.
        val texture = SurfaceTexture(false)
        bootstrapTexture = texture
        texture.setDefaultBufferSize(1, 1)
        bootstrap = Surface(texture)
        display = requireNotNull(session.createVirtualDisplay("NoriLook", bounds.width, bounds.height,
            bounds.density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, bootstrap, null, main))
        main.postDelayed({
            if (!stopped && reader == null) finishCapture("系统未确认单应用共享范围，已停止。请改用选图。")
        }, 8000)
    }

    private fun releaseBootstrap() {
        runCatching { bootstrap?.release() }
        runCatching { bootstrapTexture?.release() }
        bootstrap = null
        bootstrapTexture = null
    }

    private fun attachIfReady() {
        if (bubble || stopped || !visible || reader != null) return
        val (width, height) = dimensions ?: return
        runCatching {
            require(allowed())
            val bounds = requireNotNull(screen)
            val (w, h) = bounds.scaled(width, height)
            val thread = HandlerThread("NoriLookFrames").also { it.start() }
            frames = thread
            val source = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
            reader = source
            source.setOnImageAvailableListener({ process(it) }, Handler(thread.looper))
            val output = requireNotNull(display)
            output.resize(w, h, bounds.density)
            output.surface = source.surface
            releaseBootstrap()
            synchronized(Companion) {
                require(epoch.get() == lease && instance === this)
                state = "active"
            }
        }.onFailure { finishCapture("共享画面不可用，请改用选图") }
    }

    private fun requestFrame(done: (() -> Unit)? = null) {
        val request = SystemClock.elapsedRealtimeNanos().coerceAtLeast(1)
        if (!valid(lease.toString()) || !wanted.compareAndSet(0, request)) { done?.invoke(); return }
        if (bubble) {
            frameDone = done
            runCatching {
                val bounds = requireNotNull(screen)
                val (w, h) = bounds.scaled(bounds.width, bounds.height, bubble = true)
                val thread = frames ?: HandlerThread("NoriLookFrames").also { it.start(); frames = it }
                // A fresh surface also requests a frame from a completely static screen.
                val source = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
                reader = source
                source.setOnImageAvailableListener({ process(it) }, Handler(thread.looper))
                requireNotNull(display).surface = source.surface
            }.onFailure { finishCapture("未能获取屏幕画面") }
            main.postDelayed({
                if (frameDone === done && !stopped && reader != null) finishCapture("未收到新画面，请重试")
            }, 5000)
            return
        }
        main.postDelayed({
            if (wanted.compareAndSet(request, 0) && valid(lease.toString())) {
                synchronized(Companion) { if (lease == epoch.get()) error = "未收到新画面，请稍后再试" }
            }
        }, 5000)
    }

    // Always drain the producer. Only the next frame after a user request is encoded or retained.
    private fun process(source: ImageReader) {
        if (stopped) return
        runCatching {
            val request = wanted.get()
            val frame = source.acquireLatestImage() ?: return
            val result = frame.use {
                if (request == 0L || !wanted.compareAndSet(request, 0) || !valid(lease.toString())) return
                encode(it)
            }
            if (result == null) {
                main.post { finishCapture("画面为空或受保护，已停止共享") }
                return
            }
            if (bubble) {
                main.post {
                    if (reader !== source || stopped) return@post
                    runCatching {
                        requireNotNull(display).surface = null
                        source.setOnImageAvailableListener(null, null)
                        reader = null
                        Handler(requireNotNull(frames).looper).post { source.close() }
                        require(valid(lease.toString()))
                        synchronized(Companion) { if (lease == epoch.get()) preview = result }
                        restoreBubble()
                    }.onFailure { finishCapture("共享画面已失效") }
                }
                return
            }
            if (valid(lease.toString())) synchronized(Companion) {
                if (lease == epoch.get() && instance === this && state == "active") preview = result
            }
        }.onFailure { main.post { finishCapture("画面不可用，请重新选择") } }
    }

    private fun encode(frame: Image): String? {
        val plane = frame.planes[0]
        val rgba = visibleRgba(plane.buffer, frame.width, frame.height, plane.rowStride, plane.pixelStride)
        val bitmap = Bitmap.createBitmap(frame.width, frame.height, Bitmap.Config.ARGB_8888)
        try {
            bitmap.copyPixelsFromBuffer(rgba)
            val color = bitmap.getPixel(0, 0)
            if ((0 until bitmap.height step 12).all { y ->
                (0 until bitmap.width step 12).all { x -> bitmap.getPixel(x, y) == color }
            }) return null
            val output = ByteArrayOutputStream()
            check(bitmap.compress(Bitmap.CompressFormat.JPEG, 85, output))
            return "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
        } finally { bitmap.recycle() }
    }

    private fun restoreBubble() {
        val done = frameDone
        frameDone = null
        done?.invoke()
    }

    private fun finishCapture(reason: String = "") {
        if (stopped) return
        stopped = true
        restoreBubble()
        releasePointer?.invoke()
        releasePointer = null
        wanted.set(0)
        synchronized(Companion) {
            if (instance === this) {
                if (epoch.get() == lease) {
                    epoch.incrementAndGet()
                    state = "idle"
                    preview = null
                    error = reason
                }
                instance = null
            }
        }
        main.removeCallbacksAndMessages(null)
        if (listening) runCatching { unregisterReceiver(lock) }
        runCatching { projection?.unregisterCallback(callback) }
        runCatching { display?.release() }
        releaseBootstrap()
        runCatching { projection?.stop() }
        val old = reader
        runCatching { old?.setOnImageAvailableListener(null, null) }
        val thread = frames
        if (thread == null || !Handler(thread.looper).post { old?.close() }) old?.close()
        thread?.quitSafely()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() { finishCapture(); super.onDestroy() }
}

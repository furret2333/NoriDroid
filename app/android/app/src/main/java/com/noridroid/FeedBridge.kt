package com.noridroid

import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Future
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

/** A build variant may supply its transport at application startup. Never selectable by Web content. */
internal fun interface FeedTransportProvider {
    fun feedTransport(ledger: UsageLedger): FeedTransport
}

/** One instance per main WebView. No feed capability is registered on either floating window. */
internal class FeedBridge(
    private val post: (Runnable) -> Unit,
    private val deliver: (String) -> Unit,
    private val transport: FeedTransport = FeedTransport(),
    private val timeoutMs: Long = 10_000
) : AutoCloseable {
    constructor(view: WebView) : this(
        post = { view.post(it) },
        transport = UsageLedger.get(view.context).let { ledger ->
            (view.context.applicationContext as? FeedTransportProvider)?.feedTransport(ledger)
                ?: FeedTransport(ledger = ledger)
        },
        deliver = { payload ->
            val quoted = JSONObject.quote(payload).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
            view.evaluateJavascript("window.__noriFeedResult && window.__noriFeedResult($quoted)", null)
        }
    )

    private class Job {
        val call = FeedCall()
        lateinit var timer: Future<*>
        lateinit var worker: Future<*>
        var finished = false
    }

    private val pending = mutableMapOf<String, Job>()
    private val idPattern = Regex("[A-Za-z0-9_-]{1,64}")
    private val maxPending = 12
    private val workers = ThreadPoolExecutor(5, 5, 30, TimeUnit.SECONDS, ArrayBlockingQueue(maxPending)).apply {
        allowCoreThreadTimeOut(true)
    }
    private val timers = ScheduledThreadPoolExecutor(2).apply { removeOnCancelPolicy = true }
    private var closed = false

    @JavascriptInterface
    @Synchronized
    fun request(requestId: String?, op: String?, arg: String?) {
        if (closed || requestId == null || !idPattern.matches(requestId) || pending.containsKey(requestId)) return
        if (pending.size >= maxPending) {
            post(Runnable {
                synchronized(this) {
                    if (!closed && !pending.containsKey(requestId)) deliver(error(requestId, "unavailable"))
                }
            })
            return
        }
        val job = Job()
        pending[requestId] = job
        job.timer = timers.schedule({
            complete(requestId, job, error(requestId, "timeout"), expired = true)
        }, timeoutMs, TimeUnit.MILLISECONDS)
        job.worker = workers.submit {
            val result = try {
                if (op == null || arg == null) throw FeedError("invalid")
                val request = FeedRequest.create(op, arg)
                val body = transport.read(request, job.call)
                val items = FeedItems(request).parse(body)
                JSONObject().put("requestId", requestId).put("ok", true).put("items", items).toString()
            } catch (failure: FeedError) {
                error(requestId, failure.code, failure.retryAfter)
            } catch (_: SocketTimeoutException) {
                error(requestId, "timeout")
            } catch (_: SSLException) {
                error(requestId, "unavailable")
            } catch (_: IOException) {
                error(requestId, "offline")
            } catch (_: Exception) {
                // Never return remote body, endpoint, search terms, or platform exception messages.
                error(requestId, "invalid")
            }
            complete(requestId, job, result)
        }
    }

    @Synchronized
    private fun complete(id: String, job: Job, payload: String, expired: Boolean = false) {
        if (pending[id] !== job || job.finished) return
        job.finished = true
        job.timer.cancel(false)
        if (expired) interrupt(job)
        // Keep the job identifiable until the UI thread actually receives it. Cancel can win here.
        post(Runnable {
            synchronized(this) {
                if (pending[id] !== job) return@Runnable
                pending.remove(id)
                deliver(payload)
            }
        })
    }

    private fun error(id: String, code: String, retry: Long? = null) =
        JSONObject().put("requestId", id).put("ok", false).put("code", code).put("retryAfter", retry).toString()

    @JavascriptInterface
    @Synchronized
    fun cancel(requestId: String?) {
        pending.remove(requestId)?.let { interrupt(it) }
    }

    private fun interrupt(job: Job) {
        job.timer.cancel(false)
        val connection = job.call.cancel()
        job.worker.cancel(true)
        workers.purge()
        // Socket teardown can block. Do not run it on the UI or JS interface thread.
        if (connection != null) timers.execute { connection.disconnect() }
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        pending.values.forEach { interrupt(it) }
        pending.clear()
        workers.shutdownNow()
        timers.shutdown()
    }
}

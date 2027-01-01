package com.noridroid

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HttpsURLConnection

internal class FeedError(val code: String, val retryAfter: Long? = null) : IOException(code)

/** Only subscription and article reads accept public HTTPS URLs. Never accept headers or a body. */
internal class FeedRequest private constructor(val op: String, val arg: String, val url: URL) {
    var effectiveUrl: URL = url

    companion object {
        private val topicId = Regex("[1-9][0-9]{0,14}")

        fun create(op: String, arg: String): FeedRequest {
            if (op !in setOf("search", "topic", "replies", "hnItem", "godot", "subscription", "article", "shows", "episodes") && arg.isNotEmpty()) throw FeedError("invalid")
            val address = when (op) {
                "subscription", "article" -> PublicFeed.address(arg) ?: throw FeedError("denied")
                "bangumi" -> "https://api.bgm.tv/calendar"
                "charts" -> "https://rss.marketingtools.apple.com/api/v2/cn/podcasts/top/25/podcasts.json"
                "episodes" -> {
                    if (!topicId.matches(arg)) throw FeedError("invalid")
                    "https://itunes.apple.com/lookup?country=cn&entity=podcastEpisode&limit=10&id=$arg"
                }
                "tech", "music", "search", "shows" -> {
                    val term = when (op) {
                        "tech" -> "科技"
                        "music" -> "音乐"
                        else -> {
                            if (arg.length > 100 || arg.isBlank() || arg.any { it.isISOControl() }) throw FeedError("invalid")
                            arg.trim()
                        }
                    }
                    "https://itunes.apple.com/search?term=${URLEncoder.encode(term, "UTF-8")}&country=cn&" +
                        if (op == "shows") "media=podcast&entity=podcast&limit=10" else "entity=podcastEpisode&limit=12"
                }
                "godot" -> {
                    if (arg.isNotEmpty() && !arg.matches(Regex("[2-9]|10"))) throw FeedError("invalid")
                    "https://api.github.com/repos/godotengine/godot/releases?per_page=6" +
                        if (arg.isEmpty()) "" else "&page=$arg"
                }
                "v2ex" -> "https://www.v2ex.com/api/topics/latest.json"
                "hot" -> "https://www.v2ex.com/api/topics/hot.json"
                "hn" -> "https://hacker-news.firebaseio.com/v0/topstories.json"
                "hnItem" -> {
                    if (!topicId.matches(arg)) throw FeedError("invalid")
                    "https://hacker-news.firebaseio.com/v0/item/$arg.json"
                }
                "topic", "replies" -> {
                    if (!topicId.matches(arg)) throw FeedError("invalid")
                    if (op == "topic") "https://www.v2ex.com/api/topics/show.json?id=$arg"
                    else "https://www.v2ex.com/api/replies/show.json?topic_id=$arg"
                }
                else -> FeedRss.sources[op]?.endpoint ?: throw FeedError("denied")
            }
            return FeedRequest(op, arg, URL(address))
        }
    }
}

/** Created per request. A cancellation before open must still prevent the first network read. */
internal class FeedCall {
    val publicCall = AtomicReference<okhttp3.Call?>()
    private val current = AtomicReference<HttpURLConnection?>()
    @Volatile private var stopped = false

    val cancelled get() = stopped

    fun checkActive() {
        if (stopped || Thread.currentThread().isInterrupted) throw FeedError("timeout")
    }

    fun cancel(): HttpURLConnection? {
        stopped = true
        publicCall.getAndSet(null)?.cancel()
        return current.getAndSet(null)
    }

    fun <T> use(connection: HttpURLConnection, read: () -> T): T {
        current.set(connection)
        try {
            checkActive()
            return read()
        } finally {
            current.getAndSet(null)?.disconnect()
        }
    }
}

/** No WebView cookies or chat credentials. All known endpoints are direct HTTPS GETs. */
internal class FeedTransport(
    private val connect: ((URL) -> HttpURLConnection)? = null,
    private val now: () -> Long = System::currentTimeMillis,
    private val ledger: UsageLedger? = null
) {
    private val blockedUntil = mutableMapOf<String, Long>()

    fun read(request: FeedRequest, call: FeedCall): String {
        call.checkActive()
        if (request.op in setOf("subscription", "article") && connect == null) return readPublic(request, call)
        val host = request.url.host
        checkRate(host)
        val connection = (connect?.invoke(request.url) ?: request.url.openConnection() as HttpsURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            useCaches = false
            connectTimeout = 5_000
            readTimeout = 6_000
            setRequestProperty("User-Agent", "NoriDroid/2.5 (public feed reader)")
            setRequestProperty("Accept", if (request.op in FeedRss.sources) "application/rss+xml, application/atom+xml, application/xml" else "application/json, text/javascript")
        }
        val attempt = ledger?.let { it.Attempt(UsageLedger.Tag("feed"), request.op) }
        val bytes = ByteArrayOutputStream()
        try {
            return call.use(connection) {
                attempt?.start()
                val status = connection.responseCode
                call.checkActive()
                if (status != 200) handleError(host, status, connection::getHeaderField)
                // Also cap the decoded stream for chunked and transparently decompressed responses.
                val limit = if (request.op == "replies" || request.op == "godot") 3 * 1024 * 1024 else 1024 * 1024
                if (connection.contentLengthLong > limit) throw FeedError("invalid")
                readLimited(connection.inputStream, bytes, limit, call)
                attempt?.completed = true
                bytes.toString("UTF-8").removePrefix("\uFEFF")
            }
        } finally {
            attempt?.finish(call.cancelled, bytes.size())
        }
    }

    private fun checkRate(host: String) {
        synchronized(blockedUntil) {
            val remaining = (blockedUntil[host] ?: 0) - now()
            if (remaining > 0) throw FeedError("limited", (remaining + 999) / 1000)
        }
    }

    private fun readPublic(request: FeedRequest, call: FeedCall): String {
        val article = request.op == "article"
        val seen = mutableSetOf<String>()
        var url = request.arg
        while (seen.add(url)) {
            call.checkActive()
            val host = URL(url).host.lowercase(Locale.ROOT)
            checkRate(host)
            val remote = PublicFeed.newCall(url, article)
            val attempt = ledger?.let { it.Attempt(UsageLedger.Tag("feed"), request.op) }
            val bytes = ByteArrayOutputStream()
            call.publicCall.set(remote)
            try {
                call.checkActive()
                attempt?.start()
                remote.execute().use { response ->
                    if (response.code in setOf(301, 302, 303, 307, 308)) {
                        url = PublicFeed.redirect(url, response.header("Location"), seen.size - 1)
                        attempt?.completed = true
                    } else {
                        if (response.code != 200) handleError(host, response.code) { response.header(it) }
                        val body = response.body ?: throw FeedError("invalid")
                        val type = body.contentType()
                        if (article && type != null && type.subtype !in setOf("html", "xhtml+xml")) throw FeedError("invalid")
                        val limit = (if (article) 2 else 3) * 1024 * 1024
                        if (body.contentLength() > limit) throw FeedError("invalid")
                        readLimited(body.byteStream(), bytes, limit, call)
                        request.effectiveUrl = URL(url)
                        attempt?.completed = true
                        return bytes.toString(type?.charset()?.name() ?: "UTF-8").removePrefix("\uFEFF")
                    }
                }
            } finally {
                call.publicCall.set(null)
                attempt?.finish(call.cancelled, bytes.size())
            }
        }
        throw FeedError("denied")
    }

    private fun readLimited(stream: java.io.InputStream, bytes: ByteArrayOutputStream, limit: Int, call: FeedCall) {
        stream.use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                call.checkActive()
                val count = input.read(buffer)
                if (count < 0) break
                if (bytes.size() + count > limit) throw FeedError("invalid")
                bytes.write(buffer, 0, count)
            }
        }
        call.checkActive()
    }

    private fun handleError(host: String, status: Int, header: (String) -> String?): Nothing {
        val retry = header("Retry-After")?.trim()
        val exhausted = header("X-RateLimit-Remaining") == "0"
        if (status == 429 || (status == 403 && (exhausted || retry != null)) || (status == 503 && retry != null)) {
            val time = now()
            val until = retry?.toLongOrNull()?.coerceIn(0L, 86_400L)?.let { time + it * 1000 }
                ?: retry?.let { runCatching { SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss z", Locale.US).parse(it)?.time }.getOrNull() }
                ?: header("X-RateLimit-Reset")?.toLongOrNull()?.times(1000)
                ?: (time + 60_000)
            synchronized(blockedUntil) {
                val end = maxOf(blockedUntil[host] ?: 0L, until.coerceIn(time + 1000, time + 86_400_000))
                blockedUntil[host] = end
                throw FeedError("limited", (end - time + 999) / 1000)
            }
        }
        throw FeedError(when (status) {
            in 300..399, 401, 403, 451 -> "denied"
            410 -> "gone"
            404 -> "missing"
            408, 504 -> "timeout"
            else -> "unavailable"
        })
    }
}

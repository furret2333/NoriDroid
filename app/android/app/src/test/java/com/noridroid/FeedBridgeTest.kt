package com.noridroid

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class FeedBridgeTest {
    private val tech = FeedRequest.create("tech", "")

    private open class Response(
        private val status: Int = 200,
        private val headers: Map<String, String> = emptyMap(),
        private val bytes: ByteArray = """{"results":[]}""".toByteArray()
    ) : HttpURLConnection(URL("https://example.invalid/")) {
        val disconnected = CountDownLatch(1)
        var opened = false
        override fun connect() = Unit
        override fun usingProxy() = false
        override fun disconnect() { disconnected.countDown() }
        override fun getResponseCode() = status
        override fun getHeaderField(name: String) = headers[name]
        override fun getContentLengthLong(): Long = headers["Content-Length"]?.toLong() ?: -1
        override fun getInputStream(): InputStream {
            opened = true
            return ByteArrayInputStream(bytes)
        }
    }

    private class SlowResponse : Response() {
        val started = CountDownLatch(1)
        override fun getResponseCode(): Int {
            started.countDown()
            try {
                disconnected.await(5, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
                // Simulate a socket that still returns after cancellation.
            }
            return 200
        }
    }

    @Test fun pagingAndMissingAreNotRemoval() {
        assertTrue(FeedRequest.create("godot", "2").url.query.endsWith("&page=2"))
        for (page in listOf("0", "11", "2&url=x", "3.5")) {
            assertThrows(FeedError::class.java) { FeedRequest.create("godot", page) }
        }
        for ((status, code) in mapOf(403 to "denied", 404 to "missing", 410 to "gone", 503 to "unavailable")) {
            val failure = assertThrows(FeedError::class.java) {
                FeedTransport({ Response(status) }).read(FeedRequest.create("topic","23"), FeedCall())
            }
            assertEquals(code, failure.code)
        }
    }

    @Test fun directGetDoesNotUseCachesFollowRedirectsOrForwardCredentials() {
        val connection = Response(302, mapOf("Location" to "https://other.invalid"))
        val error = assertThrows(FeedError::class.java) {
            FeedTransport({ connection }).read(tech, FeedCall())
        }
        assertEquals("denied", error.code)
        assertFalse(connection.instanceFollowRedirects)
        assertFalse(connection.useCaches)
        assertEquals("GET", connection.requestMethod)
        assertNull(connection.getRequestProperty("Cookie"))
        assertNull(connection.getRequestProperty("Authorization"))
        assertTrue(connection.connectTimeout in 1..5_000)
        assertTrue(connection.readTimeout in 1..6_000)
        assertFalse(connection.opened)
        assertEquals(0L, connection.disconnected.count)
    }

    @Test fun rejectsOversizedDeclaredAndUnknownLengthBodies() {
        val declared = Response(headers = mapOf("Content-Length" to "9999999999"))
        val chunked = Response(bytes = ByteArray(1_048_577))
        for (connection in listOf(declared, chunked)) {
            val error = assertThrows(FeedError::class.java) { FeedTransport({ connection }).read(tech, FeedCall()) }
            assertEquals("invalid", error.code)
            assertEquals(0L, connection.disconnected.count)
        }
        assertFalse(declared.opened)
        assertTrue(chunked.opened)
    }

    @Test fun retryAfterHonoredAcrossAppleQueriesWithoutDelayingOtherSources() {
        var time = 1_000_000L
        var attempts = 0
        val transport = FeedTransport({
            attempts++
            if (attempts == 1) Response(429, mapOf("Retry-After" to "64")) else Response()
        }, { time })
        val limited = assertThrows(FeedError::class.java) { transport.read(tech, FeedCall()) }
        assertEquals("limited", limited.code)
        assertEquals(64L, limited.retryAfter)
        time += 3_400
        assertEquals(61L, assertThrows(FeedError::class.java) {
            transport.read(FeedRequest.create("search", "雨"), FeedCall())
        }.retryAfter)
        assertEquals(1, attempts)
        transport.read(FeedRequest.create("godot", ""), FeedCall())
        time += 61_000
        transport.read(tech, FeedCall())
        assertEquals(3, attempts)
    }

    @Test fun dateRetryAndGithubRateResetTimestampsBecomeSeconds() {
        for (response in listOf(
            Response(503, mapOf("Retry-After" to "Mon, 01 Jan 2024 00:01:30 GMT")),
            Response(403, mapOf("X-RateLimit-Remaining" to "0", "X-RateLimit-Reset" to "1704067290"))
        )) {
            val transport = FeedTransport({ response }, { 1704067200000L })
            val error = assertThrows(FeedError::class.java) { transport.read(FeedRequest.create("godot", ""), FeedCall()) }
            assertEquals("limited", error.code)
            assertEquals(90L, error.retryAfter)
            assertFalse(response.opened)
        }
    }

    @Test fun cancelledCallCannotStartAConnection() {
        val call = FeedCall()
        call.cancel()
        var connected = false
        assertThrows(FeedError::class.java) { FeedTransport({ connected = true; Response() }).read(tech, call) }
        assertFalse(connected)
    }

    @Test fun bridgeReturnsOnlyTypedResultsAndRejectsUrlRequestsBeforeConnecting() {
        val attempts = AtomicInteger()
        val transport = FeedTransport({
            when (attempts.incrementAndGet()) {
                1 -> throw UnknownHostException("private endpoint")
                2 -> throw SocketTimeoutException("private endpoint")
                3 -> Response(500)
                4 -> Response(429, mapOf("Retry-After" to "15"))
                else -> Response()
            }
        })
        val results = LinkedBlockingQueue<String>()
        FeedBridge({ it.run() }, { results.add(it) }, transport).use { bridge ->
            fun submit(op: String, arg: String, code: String): JSONObject {
                val id = "feed-$code"
                bridge.request(id, op, arg)
                val payload = results.poll(3, TimeUnit.SECONDS) ?: error("no reply")
                assertFalse(payload.contains("private"))
                val result = JSONObject(payload)
                assertEquals(id, result.getString("requestId"))
                assertFalse(result.getBoolean("ok"))
                assertEquals(code, result.getString("code"))
                return result
            }
            submit("https://invalid.test/", "", "denied")
            submit("topic", "4&other=42", "invalid")
            assertEquals(0, attempts.get())
            submit("search", "private", "offline")
            submit("tech", "", "timeout")
            submit("music", "", "unavailable")
            assertEquals(15L, submit("tech", "", "limited").getLong("retryAfter"))
        }
    }

    @Test fun queuedUiCallbackCanBeCancelledAndCannotOverwriteReusedId() {
        val queue = LinkedBlockingQueue<Runnable>()
        val results = mutableListOf<String>()
        val bridge = FeedBridge({ queue.add(it) }, { results.add(it) }, FeedTransport({ Response() }))
        bridge.use {
            bridge.request("id", "tech", "")
            val old = queue.poll(3, TimeUnit.SECONDS) ?: error("no first result")
            bridge.cancel("id")
            bridge.request("id", "tech", "")
            val current = queue.poll(3, TimeUnit.SECONDS) ?: error("no second result")
            old.run()
            assertTrue(results.isEmpty())
            current.run()
            val result = JSONObject(results.single())
            assertTrue(result.getBoolean("ok"))
            assertEquals(0, result.getJSONArray("items").length())
            bridge.request("last", "tech", "")
            val stale = queue.poll(3, TimeUnit.SECONDS) ?: error("no final result")
            bridge.close()
            stale.run()
            assertEquals(1, results.size)
        }
    }

    @Test fun deadlineAbortsSocketAndReturnsOneTimeout() {
        val response = SlowResponse()
        val results = LinkedBlockingQueue<String>()
        FeedBridge({ it.run() }, { results.add(it) }, FeedTransport({ response }), timeoutMs = 300).use { bridge ->
            bridge.request("deadline", "tech", "")
            assertTrue(response.started.await(2, TimeUnit.SECONDS))
            val result = JSONObject(results.poll(2, TimeUnit.SECONDS) ?: error("no timeout"))
            assertEquals("timeout", result.getString("code"))
            assertTrue(response.disconnected.await(2, TimeUnit.SECONDS))
            assertFalse(response.opened)
            assertTrue(results.isEmpty())
        }
    }

    @Test fun cancelAndCloseStopActiveSocketsAndDropLateResults() {
        for (close in listOf(false, true)) {
            val response = SlowResponse()
            val results = LinkedBlockingQueue<String>()
            FeedBridge({ it.run() }, { results.add(it) }, FeedTransport({ response })).use { bridge ->
                bridge.request("stop", "tech", "")
                assertTrue(response.started.await(2, TimeUnit.SECONDS))
                if (close) bridge.close() else bridge.cancel("stop")
                assertTrue(response.disconnected.await(2, TimeUnit.SECONDS))
                assertTrue(results.isEmpty())
                assertFalse(response.opened)
            }
        }
    }
}

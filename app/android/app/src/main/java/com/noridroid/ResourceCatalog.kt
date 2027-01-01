package com.noridroid

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.net.URL
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HttpsURLConnection

/** A registry controlled by the app distributor. Network responses cannot add new hosts. */
internal class ResourceCatalog(registry: JSONObject) {
    val origins = registry.getJSONArray("origins").let { list ->
        require(list.length() <= 4)
        List(list.length()) { i ->
            val origin = list.getString(i)
            val url = URI(origin)
            require(url.scheme == "https" && !url.host.isNullOrBlank() && url.rawUserInfo == null &&
                url.rawPath.isEmpty() && url.rawQuery == null && url.fragment == null)
            origin
        }
    }

    fun parse(body: String): List<Entry> {
        val root = JSONObject(body)
        require(root.getInt("schema") == 1)
        val items = root.getJSONArray("items")
        require(items.length() <= 128)
        val ids = mutableSetOf<String>()
        val kinds = setOf("model", "voice", "persona", "sfx", "bgm", "scene")
        return List(items.length()) { i ->
            val item = items.getJSONObject(i)
            val id = item.getString("id")
            val kind = item.getString("kind")
            val version = item.getString("version")
            val license = item.getString("license")
            val minimum = item.getInt("minVersionCode")
            val status = item.getString("status")
            require(ResourceFiles.validId(id) && ids.add(id) && kind in kinds)
            require(ResourceFiles.validId(version) && minimum > 0 && license.isNotBlank() && license.length <= 240)
            require(status in setOf("available", "withdrawn", "import"))
            if (kind in setOf("persona", "voice")) require(status != "available")
            if (kind in setOf("sfx", "bgm", "scene")) require(kind == id)
            val digest = item.optString("sha256", "")
            val bytes = item.optLong("bytes")
            if (status == "available") {
                require(bytes in 1..(if (kind == "scene") 6L shl 20 else 256L shl 20))
                require(Regex("[a-f0-9]{64}").matches(digest))
            }
            val dependencies = item.getJSONArray("dependencies")
            require(dependencies.length() <= 16)
            val required = List(dependencies.length()) { j -> dependencies.getString(j) }
            require(required.all { it != id && ResourceFiles.validId(it) })
            Entry(id, kind, version, minimum, license, status, bytes, digest, required,
                item.optString("notes", "").take(320))
        }
    }

    data class Entry(
        val id: String, val kind: String, val version: String, val minimum: Int,
        val license: String, val status: String, val bytes: Long, val digest: String,
        val dependencies: List<String>, val notes: String
    ) {
        fun metadata(): JSONObject = JSONObject().put("id", id).put("version", version)
            .put("kind", kind).put("sha256", digest).put("license", license).put("bytes", bytes)
            .put("dependencies", JSONArray(dependencies)).put("minVersionCode", minimum)
            .put("status", status).put("notes", notes)
    }
}

internal class ResourceTransfer {
    @Volatile private var cancelled = false
    private val current = AtomicReference<HttpsURLConnection?>()
    fun cancel(): HttpsURLConnection? {
        cancelled = true
        return current.getAndSet(null)
    }
    fun active() {
        if (cancelled || Thread.currentThread().isInterrupted) throw CancellationException()
    }

    private fun <T> read(url: String, body: (HttpsURLConnection) -> T): T {
        active()
        val conn = URL(url).openConnection() as HttpsURLConnection
        current.set(conn)
        try {
            active()
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.requestMethod = "GET"
            conn.connectTimeout = 12_000
            conn.readTimeout = 20_000
            conn.setRequestProperty("Accept-Encoding", "identity")
            return body(conn)
        } finally {
            current.getAndSet(null)?.disconnect()
        }
    }

    fun catalog(origin: String, etag: String): Pair<String, String>? = read("$origin/v1/catalog") { conn ->
        if (etag.isNotBlank()) conn.setRequestProperty("If-None-Match", etag)
        if (conn.responseCode == 304 && etag.isNotBlank()) return@read null
        require(conn.responseCode == 200)
        val buffer = ByteArray(8192)
        val bytes = ByteArrayOutputStream()
        conn.inputStream.use { input ->
            while (true) {
                active()
                val count = input.read(buffer)
                if (count < 0) break
                require(bytes.size() + count <= 256 * 1024)
                bytes.write(buffer, 0, count)
            }
        }
        val value = conn.getHeaderField("ETag").orEmpty().takeIf { it.length <= 128 && it.none(Char::isISOControl) }.orEmpty()
        bytes.toString("UTF-8") to value
    }

    fun download(origin: String, entry: ResourceCatalog.Entry, partial: File) {
        val expectedTag = "\"${entry.digest}\""
        val proof = File(partial.parentFile, partial.name + ".etag")
        fun reset() { require(!partial.exists() || partial.delete()); proof.delete() }
        val canResume = proof.isFile && proof.readText() == expectedTag && partial.length() in 1L until entry.bytes
        if (!canResume) reset()
        val from = partial.length()
        require(partial.parentFile!!.usableSpace > entry.bytes - from + 1_048_576)
        read("$origin/v1/files/${entry.id}/${entry.version}/${entry.digest}") { conn ->
            if (canResume) {
                conn.setRequestProperty("Range", "bytes=$from-")
                conn.setRequestProperty("If-Range", expectedTag)
            }
            active()
            val status = conn.responseCode
            val tag = conn.getHeaderField("ETag")
            val append = status == 206 && canResume && tag == expectedTag &&
                conn.getHeaderField("Content-Range") == "bytes $from-${entry.bytes - 1}/${entry.bytes}"
            if (status == 416 || (status == 206 && !append)) { reset(); error("range") }
            require(status == 200 || append)
            if (!append) reset()
            if (tag == expectedTag && conn.getHeaderField("Accept-Ranges").equals("bytes", true)) proof.writeText(expectedTag)
            val budget = entry.bytes - if (append) from else 0
            require(conn.contentLengthLong < 0 || conn.contentLengthLong == budget)
            conn.inputStream.use { ResourceFiles.copy(it, partial, budget, append, ::active) }
        }
        active()
        require(partial.length() == entry.bytes)
        if (ResourceFiles.sha256(partial, ::active) != entry.digest) { reset(); error("digest") }
        proof.delete()
    }
}

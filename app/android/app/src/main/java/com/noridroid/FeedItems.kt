package com.noridroid

import org.json.JSONArray
import org.json.JSONObject
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.SAXException
import org.xml.sax.helpers.DefaultHandler
import java.io.StringReader
import java.net.URI
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.xml.parsers.SAXParserFactory

/** Project public records into the small, text-only feed contract. One parser per request. */
internal class FeedItems(private val request: FeedRequest) {
    private val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
        isLenient = false
    }
    private val items = JSONArray()
    private val seen = mutableSetOf<String>()

    fun parse(body: String): JSONArray {
        if (request.op == "article") return FeedArticle.extract(body)
        if (request.op in FeedRss.sources || request.op == "subscription") return rss(body)
        checkDepth(body)
        if (request.op == "bangumi") return calendar(JSONArray(body))
        if (request.op == "charts") return shows(JSONObject(body).getJSONObject("feed").getJSONArray("results"))
        if (request.op == "shows") return shows(JSONObject(body).getJSONArray("results"))
        if (request.op == "hn") return storyIds(JSONArray(body), 8)
        if (request.op == "hnItem") return hackerNews(JSONObject(body))
        val rows = when (request.op) {
            "tech", "music", "search", "episodes" -> JSONObject(body).getJSONArray("results")
            else -> JSONArray(body)
        }
        if (request.op == "topic" && rows.length() != 1) throw FeedError("unavailable")
        val limit = when (request.op) {
            "replies" -> 500
            "v2ex", "hot" -> 60
            "godot" -> 6
            else -> 12
        }
        var remaining = 180_000
        var skipped = 0
        for (index in 0 until rows.length()) {
            if (items.length() >= limit || remaining <= 0) break
            val row = rows.optJSONObject(index) ?: continue
            if (request.op == "godot" && (row.optBoolean("draft") || row.optBoolean("prerelease"))) {
                skipped++
                continue
            }
            if (row.optInt("deleted") != 0 || row.optBoolean("deleted")) {
                if (request.op == "topic") {
                    throw FeedError(if (row.id("id") == request.arg) "gone" else "invalid")
                }
                if (request.op == "replies" && row.id("topic_id") == request.arg) {
                    val id = row.id("id")
                    if (id != null && seen.add(id)) {
                        items.put(JSONObject().put("id", id).put("topicId", request.arg).put("deleted", true))
                    }
                }
                skipped++
                continue
            }
            if (request.op == "episodes" && (row.field("kind") != "podcast-episode" || row.id("collectionId") != request.arg)) continue
            val item = when (request.op) {
                "topic", "v2ex", "hot" -> discussion(row)
                "replies" -> reply(row)
                "godot" -> release(row)
                else -> podcast(row)
            } ?: continue
            if (request.op == "episodes") PublicFeed.address(row.field("feedUrl"))?.let { item.put("feedUrl", it) }
            if (seen.add(item.getString("id"))) {
                val size = item.optString("text", "").length + item.optString("summary", "").length
                if (size > remaining) break
                remaining -= size
                items.put(item)
            }
        }
        if (items.length() == 0 && rows.length() > skipped) throw FeedError("invalid")
        return items
    }

    // Android's org.json parser recurses into child arrays and objects without a depth limit.
    private fun checkDepth(body: String) {
        var level = 0
        var quoted = false
        var escaped = false
        for (c in body) {
            when {
                escaped -> escaped = false
                quoted && c == '\\' -> escaped = true
                c == '"' -> quoted = !quoted
                quoted -> continue
                c == '[' || c == '{' -> if (++level > 32) throw FeedError("invalid")
                c == ']' || c == '}' -> if (--level < 0) throw FeedError("invalid")
                c == '\'' || c == '/' || c == '#' -> throw FeedError("invalid")
            }
        }
        if (quoted || level != 0) throw FeedError("invalid")
    }

    private fun discussion(row: JSONObject): JSONObject? {
        val id = row.id("id") ?: return null
        if (request.op == "topic" && id != request.arg) return null
        val category = clean(row.optJSONObject("node")?.field("title").orEmpty(), 80).ifBlank { "讨论" }
        val limit = if (request.op == "topic") 8_000 else 420
        val item = topic(id, row.field("title"), clean(row.field("content"), limit), "V2EX", category,
            row.created() ?: return null, "https://www.v2ex.com/t/$id") ?: return null
        val count = row.opt("replies")?.toString()?.toIntOrNull()
        if (count != null && count >= 0) item.put("replyCount", count)
        if (request.op == "topic") row.optJSONObject("member")?.id("id")?.let { item.put("authorId", it) }
        return item
    }

    private fun reply(row: JSONObject): JSONObject? {
        if (row.id("topic_id") != request.arg) return null
        val text = clean(row.field("content"), 1_600)
        if (text.isEmpty()) return null
        // The public endpoint has no reliable floor field. Never use a filtered array index.
        return JSONObject().put("id", row.id("id") ?: return null).put("topicId", request.arg)
            .put("text", text).put("published", row.created() ?: return null)
            .apply { row.optJSONObject("member")?.id("id")?.let { put("authorId", it) } }
    }

    private fun storyIds(rows: JSONArray?, limit: Int): JSONArray {
        val result = JSONArray()
        val ids = mutableSetOf<String>()
        if (rows != null) {
            for (index in 0 until rows.length()) {
                if (result.length() >= limit) break
                val id = rows.opt(index)?.toString()?.takeIf(number::matches) ?: continue
                if (ids.add(id)) result.put(id)
            }
            if (rows.length() > 0 && result.length() == 0) throw FeedError("invalid")
        }
        return result
    }

    private fun hackerNews(row: JSONObject): JSONArray {
        if (row.id("id") != request.arg) throw FeedError("invalid")
        if (row.optBoolean("dead") || row.optBoolean("deleted")) return items
        val type = row.field("type")
        if (type != "story" && type != "comment") return items
        val time = row.id("time")?.toLongOrNull()?.takeIf { it <= 253402300799L } ?: throw FeedError("invalid")
        val data = JSONObject().put("id", request.arg).put("type", type)
            .put("published", iso.format(Date(time * 1000)))
            .put("children", storyIds(row.optJSONArray("kids"), 40))
            .put("text", newsText(row.field("text"), if (type == "story") 420 else 1600))
        if (type == "comment") {
            data.put("parent", row.id("parent") ?: throw FeedError("invalid"))
        } else {
            data.put("title", clean(row.field("title"), 180))
            val count = row.optInt("descendants", -1)
            if (count >= 0) data.put("replyCount", count)
            // External articles can only be opened by the reader. They are never fetched in this bridge.
            val url = row.field("url")
            if (url.length in 10..2048) {
                val uri = runCatching { URI(url) }.getOrNull()
                if (uri?.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null && uri.port == -1)
                    data.put("article", url)
            }
        }
        return items.put(data)
    }

    private fun release(row: JSONObject): JSONObject? {
        val url = row.field("html_url")
        if (!godotUrl.matches(url)) return null
        val name = row.field("name").ifBlank { row.field("tag_name") }
        if (name.isBlank()) return null
        return topic(row.id("id") ?: return null, "Godot · $name", clean(row.field("body"), 420),
            "Godot 官方公告", "游戏与虚拟世界", row.field("published_at"), url)
    }

    private fun shows(rows: JSONArray): JSONArray {
        for (index in 0 until minOf(rows.length(), 25)) {
            val row = rows.optJSONObject(index) ?: continue
            val id = row.id(if (request.op == "charts") "id" else "collectionId") ?: continue
            val title = clean(row.field("name").ifBlank { row.field("collectionName") }, 120)
            if (title.isNotEmpty() && seen.add(id)) items.put(JSONObject().put("id", id).put("name", title)
                .put("artist", clean(row.field("artistName"), 80)))
        }
        if (rows.length() > 0 && items.length() == 0) throw FeedError("invalid")
        return items
    }

    private fun calendar(days: JSONArray): JSONArray {
        for (day in 0 until minOf(days.length(), 7)) {
            val group = days.getJSONObject(day)
            val weekday = clean(group.getJSONObject("weekday").field("cn"), 8)
            val rows = group.getJSONArray("items")
            for (index in 0 until minOf(rows.length(), 40)) {
                val row = rows.getJSONObject(index)
                val id = row.id("id") ?: continue
                val date = row.field("air_date")
                val title = row.field("name_cn").ifBlank { row.field("name") }
                val item = topic(id, title, "$weekday · 首播 $date " + clean(row.field("summary"), 200),
                    "Bangumi", "动漫与影视", date + "T00:00:00Z", "https://bgm.tv/subject/$id") ?: continue
                if (seen.add(id)) items.put(item)
            }
        }
        if (items.length() == 0) throw FeedError("invalid")
        return items
    }

    private fun podcast(row: JSONObject): JSONObject? {
        val url = row.field("trackViewUrl")
        if (url.length > 2048) return null
        val uri = runCatching { URI(url) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.rawAuthority !in setOf("podcasts.apple.com", "itunes.apple.com")) return null
        val episode = uri.rawQuery?.split('&')?.firstOrNull { it.startsWith("i=") }?.drop(2)
        val id = row.id("trackId") ?: episode?.takeIf(number::matches) ?: return null
        if (episode != null && episode != id) return null
        val category = when (request.op) {
            "tech" -> "科技与好奇"
            "music" -> "音乐与声音"
            "episodes" -> "播客订阅"
            else -> "播客检索"
        }
        val summary = row.field("description").ifBlank { row.field("shortDescription") }
        return topic(id, row.field("trackName"), clean(summary, 420),
            clean(row.field("collectionName"), 80).ifBlank { "Apple 播客" }, category, row.field("releaseDate"), url)
    }

    private fun topic(id: String, title: String, summary: String, source: String, category: String,
                      published: String, url: String): JSONObject? {
        val heading = clean(title, 180)
        if (heading.isBlank() || published.length != 20) return null
        val date = iso.parse(published, ParsePosition(0)) ?: return null
        if (iso.format(date) != published) return null
        return JSONObject().put("id", id).put("title", heading).put("summary", summary).put("source", source)
            .put("category", category).put("published", published).put("url", url)
    }

    private fun JSONObject.field(key: String) = opt(key) as? String ?: ""
    private fun JSONObject.id(key: String) = opt(key)?.toString()?.takeIf(number::matches)
    private fun JSONObject.created() = id("created")?.toLongOrNull()?.takeIf { it <= 253402300799L }
        ?.let { iso.format(Date(it * 1000)) }

    private fun rss(input: String): JSONArray {
        // NASA embeds this legacy HTML header in a CDATA excerpt. Remove only that exact
        // text before the XML declaration checks. XML doctypes remain forbidden.
        val body = if (request.op == "nasa") input.replace(
            """<p><!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN" "http://www.w3.org/TR/REC-html40/loose.dtd">""", "<p>"
        ) else input
        // Android's SAX implementation does not support the Xerces disallow-doctype feature.
        // Reject declarations in the decoded text before parsing and block resolution independently.
        if ('\u0000' in body || "<!DOCTYPE" in body || "<!ENTITY" in body) throw FeedError("invalid")
        val parser = SAXParserFactory.newInstance().apply { isNamespaceAware = true }.newSAXParser().xmlReader
        parser.setFeature("http://xml.org/sax/features/external-general-entities", false)
        parser.setFeature("http://xml.org/sax/features/external-parameter-entities", false)
        val handler = RssHandler()
        parser.entityResolver = handler
        parser.contentHandler = handler
        parser.errorHandler = handler
        parser.parse(InputSource(StringReader(body)))
        if (request.op == "subscription") {
            val name = handler.title.ifBlank { request.effectiveUrl.host }
            for (index in 0 until items.length()) items.getJSONObject(index).put("source", name)
        }
        if (!handler.channel || (handler.hadItem && items.length() == 0)) throw FeedError("invalid")
        return items
    }

    private inner class RssHandler : DefaultHandler() {
        private val source = FeedRss.sources[request.op]
        var title = ""
        private var titleDepth = 0
        private val fields = mutableMapOf<String, String>()
        private val value = StringBuilder()
        private var depth = 0
        private var root = ""
        private var itemDepth = 0
        var channel = false
        var hadItem = false

        override fun resolveEntity(publicId: String?, systemId: String?): InputSource = throw SAXException("external entity")

        override fun startElement(uri: String, local: String, name: String, attributes: Attributes) {
            depth++
            if (depth > 32) throw SAXException("invalid rss")
            if (depth == 1) {
                root = when {
                    local == "rss" && uri.isEmpty() -> "rss"
                    local == "RDF" && uri == "http://www.w3.org/1999/02/22-rdf-syntax-ns#" -> "rdf"
                    local == "feed" && uri == "http://www.w3.org/2005/Atom" -> "atom"
                    else -> throw SAXException("invalid rss")
                }
                channel = root == "atom"
            }
            if (depth == 2 && local == "channel" && root != "atom") channel = true
            if (channel && itemDepth == 0 && local == "title" && depth == (if (root == "atom") 2 else 3)) {
                titleDepth = depth
                value.setLength(0)
            }
            val isEntry = when (root) {
                "rss" -> depth == 3 && local == "item"
                "rdf" -> depth == 2 && local == "item"
                "atom" -> depth == 2 && local == "entry"
                else -> false
            }
            if (channel && isEntry) {
                itemDepth = depth
                hadItem = true
                fields.clear()
            }
            if (itemDepth > 0 && depth == itemDepth + 1) {
                value.setLength(0)
                if (root == "atom" && local == "link" && attributes.getValue("rel").orEmpty() in listOf("", "alternate")) {
                    attributes.getValue("href")?.takeIf { it.length <= 2048 }?.let { fields["link"] = it }
                }
            }
        }

        override fun characters(ch: CharArray, start: Int, length: Int) {
            if ((titleDepth > 0 || itemDepth > 0 && depth > itemDepth) && value.length < 4096) {
                value.append(ch, start, minOf(length, 4096 - value.length))
            }
        }

        override fun endElement(uri: String, local: String, name: String) {
            if (depth == titleDepth) {
                title = newsText(value.toString(), 100)
                titleDepth = 0
            }
            if (itemDepth > 0 && depth == itemDepth + 1) {
                val body = value.toString().trim()
                if (body.isNotEmpty()) when {
                    uri == "http://purl.org/rss/1.0/modules/content/" && local == "encoded" -> fields["content"] = body
                    uri == "http://purl.org/dc/elements/1.1/" && local == "date" -> fields["pubDate"] = body
                    root == "atom" && uri == "http://www.w3.org/2005/Atom" && local in listOf("title", "id", "summary", "content", "published", "updated") -> fields[local] = body
                    (uri.isEmpty() || uri == "http://purl.org/rss/1.0/") && local in listOf("title", "description", "guid", "link", "pubDate") -> fields[local] = body
                }
            }
            if (itemDepth > 0 && depth == itemDepth) {
                itemDepth = 0
                if (items.length() < 60) addArticle()
            }
            depth--
        }

        private fun addArticle() {
            val link = if (source != null) source.canonical(fields["link"].orEmpty()) ?: return
            else {
                val raw = fields["link"] ?: fields["guid"] ?: return
                val absolute = runCatching { request.effectiveUrl.toURI().resolve(raw).toASCIIString().substringBefore('#') }.getOrNull() ?: return
                PublicFeed.address(absolute.replaceFirst(Regex("^http://"), "https://")) ?: return
            }
            if (request.op == "godotAtom" && !link.endsWith("-stable")) return
            val guid = (fields["guid"] ?: fields["id"])?.takeIf { it.length in 1..200 && it.none(Char::isISOControl) } ?: link
            val raw = fields["pubDate"] ?: fields["published"] ?: fields["updated"] ?: return
            val published = FeedRss.date(raw) ?: return
            val item = topic(guid, fields["title"].orEmpty(), newsText((fields["description"] ?: fields["summary"] ?: fields["content"]).orEmpty(), 420),
                source?.publisher ?: request.effectiveUrl.host, source?.category ?: "我的订阅", iso.format(published), link) ?: return
            if (seen.add(guid)) items.put(item)
        }
    }

    private companion object {
        val number = Regex("[1-9][0-9]{0,14}")
        val godotUrl = Regex("https://github\\.com/godotengine/godot/releases/tag/[a-zA-Z0-9_.+-]{1,128}")
        val tag = Regex("</?[A-Za-z][^<>]*>")
        val entity = Regex("""&(?:amp|lt|gt|quot|apos|nbsp|#x[0-9a-fA-F]{1,6}|#[0-9]{1,7});""")
        val names = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ")
        fun newsText(text: String, limit: Int): String {
            val plain = text.take(limit * 4).replace(tag, " ")
            return entity.replace(plain) { match ->
                val code = match.value.drop(1).dropLast(1)
                val point = if (code.startsWith("#x")) code.drop(2).toIntOrNull(16) else code.drop(1).toIntOrNull()
                names[code] ?: if (point != null && point in 32..0x10ffff && point !in 0xd800..0xdfff)
                    String(Character.toChars(point)) else match.value
            }.replace(whitespace, " ").trim().take(limit).dropLastWhile(Char::isHighSurrogate)
        }
        val whitespace = Regex("[\\s\\p{Cc}]+")
        fun clean(text: String, limit: Int) = text.take(limit * 4).replace(tag, " ")
            .replace(whitespace, " ").trim().take(limit).dropLastWhile(Char::isHighSurrogate)
    }
}

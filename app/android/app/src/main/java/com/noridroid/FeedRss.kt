package com.noridroid

import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Registered RSS endpoints and the separate reading-page policy for each publisher. */
internal class FeedRss(
    val endpoint: String,
    val publisher: String,
    val category: String,
    private val article: Regex
) {
    fun canonical(raw: String): String? {
        val link = raw.removePrefix("http://").let { if (raw.startsWith("http://")) "https://$it" else raw }
        return link.takeIf(article::matches)
    }

    companion object {
        val sources = mapOf(
            "ithome" to FeedRss("https://www.ithome.com/rss/", "IT之家", "科技与好奇",
                Regex("""https://www\.ithome\.com/[0-9/]+\.htm""")),
            "appinn" to FeedRss("https://www.appinn.com/feed/", "小众软件", "软件与创作",
                Regex("""https://www\.appinn\.com/[-a-zA-Z0-9_%]+/""")),
            "life" to FeedRss("https://www.chinanews.com.cn/rss/life.xml", "中新网生活", "生活与城市",
                Regex("""https://www\.chinanews\.com\.cn/[a-z]+/[0-9/-]+\.shtml""")),
            "godotNews" to FeedRss("https://godotengine.org/rss.xml", "Godot 博客", "游戏与虚拟世界",
                Regex("""https://godotengine\.org/article/[-a-zA-Z0-9_]+/""")),
            "godotAtom" to FeedRss("https://github.com/godotengine/godot/releases.atom", "Godot 发布 · Atom", "游戏与虚拟世界",
                Regex("""https://github\.com/godotengine/godot/releases/tag/[a-zA-Z0-9_.+-]{1,128}""")),
            "nasa" to FeedRss("https://www.nasa.gov/feed/", "NASA", "科学与发现",
                Regex("""https://(?:www|science)\.nasa\.gov/[-a-zA-Z0-9_/]+/""")),
            "sspai" to FeedRss("https://sspai.com/feed", "少数派", "科技与创作",
                Regex("""https://sspai\.com/post/[1-9][0-9]{0,14}""")),
            "gcores" to FeedRss("https://www.gcores.com/rss", "机核", "游戏与虚拟世界",
                Regex("""https://(?:www\.)?gcores\.com/(?:articles|radios|videos)/[1-9][0-9]{0,14}/?""")),
            "douban" to FeedRss("https://www.douban.com/feed/review/movie", "豆瓣影评", "动漫与影视",
                Regex("""https://(?:movie|www)\.douban\.com/review/[1-9][0-9]{0,14}/?""")),
            "ifanr" to FeedRss("https://www.ifanr.com/feed", "爱范儿", "科技与好奇",
                Regex("""https://(?:www\.)?ifanr\.com/(?:app/|minapp/|article/)?[1-9][0-9]{0,14}/?(?:\?[A-Za-z0-9_=&.%+-]{1,240})?""")),
            "solidot" to FeedRss("https://www.solidot.org/index.rss", "Solidot", "科学与发现",
                Regex("""https://(?:www\.)?solidot\.org/story\?sid=[1-9][0-9]{0,14}"""))
        )

        fun date(raw: String): Date? {
            if (raw.length !in 16..64) return null
            val normalized = raw.replace(Regex("""([+-]\d{2}):(\d{2})$"""), "$1$2").replace(Regex("""Z$"""), "+0000")
            for (pattern in listOf("EEE, dd MMM yyyy HH:mm:ss Z", "dd MMM yyyy HH:mm:ss Z",
                "yyyy-MM-dd'T'HH:mm:ssZ", "yyyy-MM-dd'T'HH:mm:ss.SSSZ")) {
                val parser = SimpleDateFormat(pattern, Locale.US).apply { isLenient = false }
                val pos = ParsePosition(0)
                val date = parser.parse(normalized, pos)
                if (date != null && pos.index == normalized.length) return date
            }
            return null
        }
    }
}

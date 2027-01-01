package com.noridroid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class FeedItemsTest {
    private fun parse(op: String, body: String, arg: String = "") = FeedItems(FeedRequest.create(op, arg)).parse(body)
    private fun bad(op: String, body: String, arg: String = "") {
        assertThrows(Exception::class.java) { parse(op, body, arg) }
    }

    @Test fun fixedEndpointsDoNotAllowUrlsOrExtraParameters() {
        val tech = FeedRequest.create("tech", "").url
        assertEquals("https", tech.protocol)
        assertEquals("itunes.apple.com", tech.host)
        assertEquals("/search", tech.path)
        assertTrue(tech.query.startsWith("term=%E7%A7%91%E6%8A%80&"))
        assertTrue(FeedRequest.create("music", "").url.query.startsWith("term=%E9%9F%B3%E4%B9%90&"))
        val search = FeedRequest.create("search", "abc &limit=99#").url
        assertEquals("term=abc+%26limit%3D99%23&country=cn&entity=podcastEpisode&limit=12", search.query)
        assertEquals("https://api.github.com/repos/godotengine/godot/releases?per_page=6", FeedRequest.create("godot", "").url.toString())
        assertEquals("https://www.v2ex.com/api/topics/latest.json", FeedRequest.create("v2ex", "").url.toString())
        assertEquals("https://www.v2ex.com/api/topics/show.json?id=42", FeedRequest.create("topic", "42").url.toString())
        assertEquals("https://www.v2ex.com/api/replies/show.json?topic_id=42", FeedRequest.create("replies", "42").url.toString())
        assertEquals("https://sspai.com/feed", FeedRequest.create("sspai", "").url.toString())
        for ((op, arg) in listOf("search" to " ", "search" to "a".repeat(101), "search" to "x\n",
            "topic" to "0", "replies" to "1&topic_id=3", "topic" to "-1", "topic" to "001",
            "godot" to "https://other.invalid", "https://example.org" to "", "v2ex" to "page=2")) {
            assertThrows(FeedError::class.java) { FeedRequest.create(op, arg) }
        }
    }

    @Test fun appleProjectsOnlyEpisodeMetadataAndFiltersWrongLinksAndDates() {
        val episode = JSONObject().put("trackId", 1000808643594L)
            .put("trackViewUrl", "https://podcasts.apple.com/cn/podcast/id1?i=1000808643594&uo=4")
            .put("trackName", "  <b>节目</b>  ").put("description", JSONObject.NULL).put("shortDescription", "  第一集\n 摘要")
            .put("releaseDate", "2026-12-21T09:00:00Z").put("episodeUrl", "private media link")
        val invalidLink = JSONObject(episode.toString()).put("trackViewUrl", "https://podcasts.apple.com@invalid.test/")
        val invalidDate = JSONObject(episode.toString()).put("releaseDate", "2026-02-31T09:00:00Z")
        val body = JSONObject().put("results", JSONArray().put(invalidLink).put(invalidDate).put(episode).put(episode)).toString()
        val result = parse("tech", body)
        assertEquals(1, result.length())
        val first = result.getJSONObject(0)
        assertEquals("1000808643594", first.getString("id"))
        assertEquals("节目", first.getString("title"))
        assertEquals("第一集 摘要", first.getString("summary"))
        assertEquals("科技与好奇", first.getString("category"))
        assertFalse(first.has("episodeUrl"))
        assertEquals("音乐与声音", parse("music", body).getJSONObject(0).getString("category"))
        assertEquals("播客检索", parse("search", body, "雨").getJSONObject(0).getString("category"))
        assertEquals(0, parse("tech", """{"results":[]}""").length())
        bad("tech", """{"results":[{}]}""")
        bad("tech", """{"results":[${invalidLink}]}""")
    }

    @Test fun godotOmitsDraftsAndPreviewsAndRejectsOtherRepositories() {
        val stable = """{"id":42,"tag_name":"4.8-stable","published_at":"2026-12-10T19:16:23Z","html_url":"https://github.com/godotengine/godot/releases/tag/4.8-stable"}"""
        val outputs = parse("godot", """[{"draft":true},{"prerelease":true},$stable]""")
        assertEquals(1, outputs.length())
        assertEquals("Godot · 4.8-stable", outputs.getJSONObject(0).getString("title"))
        assertEquals(0, parse("godot", """[{"draft":true}]""").length())
        bad("godot", "[" + stable.replace("godotengine", "other") + "]")
    }

    @Test fun v2exKeepsStableIdsPlainContentAndKnownCountsOnly() {
        val row = JSONObject().put("title", "同一件事").put("id", 1266857).put("created", 1704067200)
            .put("replies", 147).put("content", "甲".repeat(900)).put("node", JSONObject().put("title", "问与答"))
            .put("content_rendered", "<script>bad()</script>").put("member", "private").put("url", "https://unknown.test")
        val first = parse("v2ex", "[$row]").getJSONObject(0)
        assertEquals("https://www.v2ex.com/t/1266857", first.getString("url"))
        assertEquals("问与答", first.getString("category"))
        assertEquals("2024-01-01T00:00:00Z", first.getString("published"))
        assertEquals(147, first.getInt("replyCount"))
        assertEquals(420, first.getString("summary").length)
        assertFalse(first.toString().contains("private"))
        assertFalse(first.toString().contains("bad()"))
        assertEquals(900, parse("topic", "[$row]", "1266857").getJSONObject(0).getString("summary").length)
        bad("topic", "[$row]", "1266858")
        bad("topic", "[]", "1266857")
        row.put("deleted", 1)
        bad("topic", "[$row]", "1266857")
        assertEquals(0, parse("v2ex", "[$row]").length())
    }

    @Test fun repliesRequireTheirOwnThreadAndNeverInferFloors() {
        val one = """{"topic_id":1266857,"id":18414461,"content":"换手机","created":1704067200}"""
        val two = """{"topic_id":1266857,"id":18414725,"content":"换电池","created":1704067240}"""
        val deleted = JSONObject(one).put("deleted", true)
        val marker = parse("replies", "[$deleted]", "1266857").getJSONObject(0)
        assertTrue(marker.getBoolean("deleted"))
        assertEquals("18414461", marker.getString("id"))
        assertFalse(marker.has("text") || marker.has("content"))
        val other = one.replace("1266857", "1266858")
        val list = parse("replies", "[$other,$two,$one,$one]", "1266857")
        assertEquals(2, list.length())
        assertEquals("18414725", list.getJSONObject(0).getString("id"))
        assertEquals("1266857", list.getJSONObject(1).getString("topicId"))
        assertFalse(list.getJSONObject(1).has("floor"))
        bad("replies", "[$other]", "1266857")
        assertEquals(0, parse("replies", "[]", "1266857").length())
        val rows = JSONArray()
        for (id in 1..501) rows.put(JSONObject(one).put("id", id))
        assertEquals(500, parse("replies", rows.toString(), "1266857").length())
    }

    @Test fun deepJsonIsRejectedWithoutTreatingPunctuationInPostsAsNesting() {
        bad("v2ex", "[".repeat(1000) + "]".repeat(1000))
        val text = "1 < 2 && 3 > 2，\"例子\" " + "[".repeat(100)
        val row = JSONObject().put("id", 42).put("topic_id", 10).put("content", text).put("created", 1704067200)
        assertEquals(text, parse("replies", "[$row]", "10").getJSONObject(0).getString("text"))
    }

    @Test fun rssUsesStableGuidOrCanonicalLinkConvertsZoneAndRemovesMarkup() {
        val article = """<item><title>标题</title><link>https://sspai.com/post/121563</link>
            <description><![CDATA[导语<a href="https://invalid.test">原文</a>]]></description>
            <pubDate>Sat, 26 Dec 2026 12:01:08 +0800</pubDate></item>"""
        val second = article.replace("121563", "121577").replace("<item>", "<item><guid>id-2</guid>")
        val result = parse("sspai", "<rss><channel>$article$second$article</channel></rss>")
        assertEquals(2, result.length())
        val row = result.getJSONObject(0)
        assertEquals("https://sspai.com/post/121563", row.getString("id"))
        assertEquals("导语 原文", row.getString("summary"))
        assertEquals("2026-12-26T04:01:08Z", row.getString("published"))
        assertEquals(FeedRss.date("2026-12-26T04:01:08+00:00"), FeedRss.date("2026-12-26T04:01:08Z"))
        assertEquals("id-2", result.getJSONObject(1).getString("id"))
        bad("sspai", "<rss><channel>${article.replace("sspai.com", "invalid.test")}</channel></rss>")
        assertEquals(0, parse("sspai", "<rss><channel/></rss>").length())
    }

    @Test fun rssRejectsDtdExternalEntitiesMalformedOrUnrelatedPages() {
        bad("sspai", """<!DOCTYPE rss [<!ENTITY x SYSTEM "https://invalid.test">]><rss><channel>&x;</channel></rss>""")
        bad("sspai", """<!DOCTYPE rss SYSTEM "file:///missing"><rss><channel/></rss>""")
        bad("sspai", "<rss><channel>")
        bad("sspai", "<html><body>上游错误</body></html>")
        bad("sspai", "<rss><channel><item/></channel></rss>")
    }

    @Test fun rdfDatesAndAtomArticleLinksUseTheSamePublisherRules() {
        val rdf = """<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
            <channel/><item><title>测试</title><link>https://www.solidot.org/story?sid=123</link>
            <dc:date>2026-12-26T12:01:08+08:00</dc:date></item></rdf:RDF>"""
        assertEquals("2026-12-26T04:01:08Z", parse("solidot", rdf).getJSONObject(0).getString("published"))
        val atom = """<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>ep-4</id><title>标题</title>
            <link rel="alternate" href="https://www.gcores.com/radios/1001"/><link rel="enclosure" href="https://example.invalid/a"/>
            <summary>这是导语</summary><updated>2026-12-26T04:01:08Z</updated></entry></feed>"""
        val row = parse("gcores", atom).getJSONObject(0)
        assertEquals("ep-4", row.getString("id"))
        assertEquals("这是导语", row.getString("summary"))
        bad("sspai", atom)
    }

    @Test fun moreRssSourcesAdmitOnlyTheirOwnArticlePages() {
        val links = mapOf(
            "gcores" to "https://www.gcores.com/radios/1001",
            "douban" to "https://movie.douban.com/review/1002/",
            "ifanr" to "https://www.ifanr.com/1003",
            "solidot" to "https://www.solidot.org/story?sid=1004"
        )
        for ((channel, link) in links) {
            val rss = """<rss><channel><item><title>测试</title><link>$link</link><pubDate>Sat, 26 Dec 2026 12:01:08 +0800</pubDate></item></channel></rss>"""
            val item = parse(channel, rss).getJSONObject(0)
            assertEquals(link, item.getString("url"))
            assertEquals(link, item.getString("id"))
            bad(channel, rss.replace(link, "https://example.invalid/123"))
            bad("sspai", rss)
            assertThrows(FeedError::class.java) { FeedRequest.create(channel, link) }
        }
    }

    @Test fun authorIdIsOnlyExposedToThreadMatching() {
        val topic = """{"title":"测试","id":9,"created":1704067200,"member":{"id":7,"username":"private"}}"""
        assertFalse(parse("hot", "[$topic]").getJSONObject(0).has("authorId"))
        val detail = parse("topic", "[$topic]", "9").getJSONObject(0)
        assertEquals("7", detail.getString("authorId"))
        assertFalse(detail.toString().contains("private"))
        val reply = """{"id":42,"topic_id":9,"created":1704067200,"content":"追加","member":{"id":7}}"""
        assertEquals("7", parse("replies", "[$reply]", "9").getJSONObject(0).getString("authorId"))
    }

    @Test fun englishChannelUsesBoundedIdsAndSeparateArticleLinks() {
        assertEquals(8, parse("hn", "[1,2,2,3,4,5,6,7,8,9]").length())
        assertThrows(FeedError::class.java) { FeedRequest.create("hnItem", "9?redirect=1") }
        val item = """{"type":"story","id":8,"time":1704067200,"title":"Test","kids":[12,12,13],"url":"https://example.com/post"}"""
        val row = parse("hnItem", item, "8").getJSONObject(0)
        assertEquals(2, row.getJSONArray("children").length())
        assertEquals("https://example.com/post", row.getString("article"))
        bad("hnItem", item, "9")
        val reply = """{"type":"comment","id":12,"time":1704067200,"parent":8,"text":"<i>abc</i>"}"""
        assertEquals("8", parse("hnItem", reply, "12").getJSONObject(0).getString("parent"))
        assertEquals("I'm & you", parse("hnItem", reply.replace("abc", "I&#x27;m &amp; you"), "12").getJSONObject(0).getString("text"))
    }

    @Test fun publicSubscriptionsAreTextOnlyAndOnlyUsePublicHttps() {
        for (raw in listOf("http://example.org/rss", "https://127.0.0.1/rss", "https://server.local/",
            "https://user:pass@example.org/", "https://example.org:8080/", "https://example.org/?%74oken=1")) {
            assertThrows(FeedError::class.java) { FeedRequest.create("subscription", raw) }
        }
        for (ip in listOf("10.0.0.1", "127.0.0.1", "::1", "fe80::1", "fc00::1", "169.254.169.254", "198.18.0.42"))
            assertFalse(PublicFeed.publicAddress(java.net.InetAddress.getByName(ip)))
        assertTrue(PublicFeed.publicAddress(java.net.InetAddress.getByName("1.1.1.1")))
        val url = "https://example.org/feed"
        val atom = """<feed xmlns="http://www.w3.org/2005/Atom"><title>科学</title><entry>
            <title>新发现</title><link href="/article"/><updated>2026-12-24T00:00:00Z</updated>
            <content>&lt;b&gt;导语&lt;/b&gt;</content></entry></feed>"""
        val entry = parse("subscription", atom, url).getJSONObject(0)
        assertEquals("科学", entry.getString("source"))
        assertEquals("导语", entry.getString("summary"))
        assertEquals("https://example.org/article", entry.getString("url"))
        bad("subscription", "<!DOCTYPE feed>" + atom, url)
        bad("subscription", atom.replace("/article", "file:///etc"), url)
        val rss = """<rss><channel><title>游戏</title><item><title>更新</title><link>https://example.org/post</link>
            <pubDate>Sat, 26 Dec 2026 12:00:00 +0800</pubDate></item></channel></rss>"""
        assertEquals("游戏", parse("subscription", rss, url).getJSONObject(0).getString("source"))
    }

    @Test fun followsShowsByIdAndChecksEpisodeMembership() {
        val result = parse("shows", """{"results":[{"collectionId":12,"collectionName":"散步","artistName":"甲"}]}""", "散步")
        assertEquals("12", result.getJSONObject(0).getString("id"))
        val data = """{"results":[{"kind":"podcast","collectionId":12},{"kind":"podcast-episode","collectionId":12,
            "trackId":123,"trackName":"今天","trackViewUrl":"https://podcasts.apple.com/cn/podcast/id12?i=123",
            "releaseDate":"2026-12-21T09:00:00Z"}]}"""
        assertEquals(1, parse("episodes", data, "12").length())
        bad("episodes", data, "13")
    }

    @Test fun publicRedirectsCheckEachHopAndResolveRelativeLinks() {
        val url = "https://example.org/a/feed"
        assertEquals("https://example.org/new", PublicFeed.redirect(url, "../new", 0))
        assertEquals("https://news.example.org/rss", PublicFeed.redirect(url, "//news.example.org/rss", 2))
        for (next in listOf("http://example.org/rss", "https://localhost/", "//user:pass@example.org/",
            "//10.0.0.1/rss", "/x?token=secret", null)) {
            assertThrows(FeedError::class.java) { PublicFeed.redirect(url, next, 1) }
        }
        assertThrows(FeedError::class.java) { PublicFeed.redirect(url, "/next", 3) }
        val request = FeedRequest.create("subscription", url)
        request.effectiveUrl = java.net.URL("https://news.example.org/b/rss")
        val item = FeedItems(request).parse("""<rss xmlns:content="http://purl.org/rss/1.0/modules/content/">
            <channel><item><title>测试</title><link>item</link><content:encoded><![CDATA[<b>导语</b>]]></content:encoded>
            <pubDate>Sat, 26 Dec 2026 12:00:00 +0800</pubDate></item></channel></rss>""").getJSONObject(0)
        assertEquals("https://news.example.org/b/item", item.getString("url"))
        assertEquals("导语", item.getString("summary"))
    }

    @Test fun articleReturnsOnlyBoundedVisibleParagraphs() {
        val url = "https://example.org/post"
        val body = """<html><nav><p>链接</p></nav><article><script>alert(1)</script><p>甲 &amp; <strong>乙</strong></p>
            <p hidden>隐藏</p><p>第二段</p><aside><p>推荐</p></aside><footer>结尾</footer></article></html>"""
        val rows = parse("article", body, url)
        assertEquals(2, rows.length())
        assertEquals("甲 & 乙", rows.getString(0))
        assertEquals("第二段", rows.getString(1))
        assertEquals(60000, parse("article", "<article><p>" + "文".repeat(61000) + "</p></article>", url).getString(0).length)
        bad("article", "<script>document.write('invalid')</script>", url)
        bad("article", body, "https://127.0.0.1/article")
    }
}

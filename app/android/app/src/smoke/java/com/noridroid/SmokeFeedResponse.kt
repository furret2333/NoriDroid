package com.noridroid

import java.net.HttpURLConnection
import java.net.URL

/** Only the remote bytes are synthetic. Request rules, parsing, callbacks and counts are real. */
internal class SmokeFeedResponse(url: URL) : HttpURLConnection(url) {
    private val payload: ByteArray = samples[url.toString()] ?: throw FeedError("denied")

    override fun connect() = Unit
    override fun disconnect() = Unit
    override fun usingProxy() = false
    override fun getResponseCode() = 200
    override fun getContentLengthLong() = payload.size.toLong()
    override fun getInputStream(): java.io.InputStream = java.io.ByteArrayInputStream(payload)

    private companion object {
        fun podcast(id: Long, name: String) = """
            {"results":[{"trackId":$id,"trackViewUrl":"https://podcasts.apple.com/cn/podcast/id1?i=$id",
            "trackName":"测试样本 · $name","description":"本地合成的播客介绍","releaseDate":"2026-12-21T09:00:00Z"}]}
        """.trimIndent()

        val samples: Map<String, ByteArray> = mapOf(
            "tech" to podcast(100000000001L, "科技"),
            "music" to podcast(100000000002L, "音乐"),
            "godot" to """[{"id":42,"tag_name":"smoke-test","published_at":"2026-12-10T19:16:23Z",
                "html_url":"https://github.com/godotengine/godot/releases/tag/smoke-test"}]""",
            "v2ex" to """[{"id":12345,"created":1798000000,"title":"测试样本 · 周末的项目",
                "content":"本地合成的讨论内容","replies":0,"node":{"title":"测试"}}]""",
            "sspai" to """<rss><channel><item><title>测试样本 · 离线文章</title>
                <link>https://sspai.com/post/12345</link><description>本机样本</description>
                <pubDate>Sat, 26 Dec 2026 12:01:08 +0800</pubDate></item></channel></rss>"""
        ).mapKeys { FeedRequest.create(it.key, "").url.toString() }.mapValues { it.value.toByteArray() }
    }
}

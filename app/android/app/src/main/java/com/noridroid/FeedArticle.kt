package com.noridroid

import org.json.JSONArray
import org.jsoup.Jsoup

/** Parse downloaded markup locally. Never render HTML or load embedded resources. */
internal object FeedArticle {
    fun extract(html: String): JSONArray {
        val doc = Jsoup.parse(html)
        doc.select("script,style,noscript,template,svg,iframe,form,nav,footer,aside,button,[hidden]," +
            "[aria-hidden=true],.comments,#comments,.related,.advertisement,.share,.sidebar").remove()
        val main = doc.selectFirst("[itemprop=articleBody],.article-content,.post-content,.entry-content," +
            ".article-body,#article-content,.post-body,.rich_media_content")
            ?: doc.select("article,main,[role=main]").maxByOrNull { it.text().length }
            ?: doc.body()
        val output = JSONArray()
        var remaining = 60_000
        for (block in main.select("p,h2,h3,blockquote,pre,li")) {
            if (block.children().any { it.`is`("p,li,ul,ol,blockquote,pre") }) continue
            val text = block.text().trim()
            if (text.isEmpty() || block.select("a").sumOf { it.text().length } > text.length * 0.7) continue
            if (remaining <= 0 || output.length() >= 500) break
            val paragraph = text.take(remaining).dropLastWhile(Char::isHighSurrogate)
            if (paragraph.isNotEmpty()) output.put(paragraph)
            remaining -= paragraph.length
        }
        if (output.length() == 0 && main !== doc.body()) {
            val text = main.text().trim().take(60_000).dropLastWhile(Char::isHighSurrogate)
            if (text.isNotEmpty()) output.put(text)
        }
        if (output.length() == 0) throw FeedError("invalid")
        return output
    }
}

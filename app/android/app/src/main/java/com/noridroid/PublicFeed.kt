package com.noridroid

import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.InetAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.TimeUnit

/** Only for user-supplied public feeds. Resolve inside the client so the checked addresses
 * are the ones actually used for the TLS connection, including on subsequent lookups. */
internal object PublicFeed {
    private val domain = Regex("""(?:[a-z0-9-]+\.)+[a-z]{2,63}""")
    private val sensitive = Regex("token|secret|pass|auth|key|signature|credential|session|cookie|^sig$", RegexOption.IGNORE_CASE)

    fun address(raw: String): String? {
        if (raw.length !in 10..2048 || !raw.startsWith("https://")) return null
        val uri = runCatching { URI(raw) }.getOrNull() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (!domain.matches(host) || uri.rawAuthority != uri.host || uri.fragment != null ||
            host.substringAfterLast('.') in setOf("local", "lan", "localhost", "internal", "invalid", "test", "arpa", "onion")) return null
        val query = runCatching { URLDecoder.decode(uri.rawQuery.orEmpty(), "UTF-8") }.getOrNull() ?: return null
        if (query.split('&', ';').any { sensitive.containsMatchIn(it.substringBefore('=')) }) return null
        return raw
    }

    fun publicAddress(ip: InetAddress): Boolean {
        if (ip.isAnyLocalAddress || ip.isLoopbackAddress || ip.isLinkLocalAddress ||
            ip.isSiteLocalAddress || ip.isMulticastAddress) return false
        val bytes = ip.address.map { it.toInt() and 255 }
        val (a, b, c) = bytes
        if (bytes.size == 16) return a in 32..63 && !(a == 32 && (b == 2 || b == 1 && (c <= 1 || c == 13 && bytes[3] == 184)))
        return a in 1..223 && !(a == 100 && b in 64..127 || a == 198 && b in 18..19 ||
            a == 192 && (b == 0 || b == 88 && c == 99) || a == 198 && b == 51 && c == 100 ||
            a == 203 && b == 0 && c == 113)
    }

    fun redirect(from: String, location: String?, hops: Int): String {
        if (hops >= 3 || location.isNullOrBlank() || location.length > 2048) throw FeedError("denied")
        val next = runCatching { URI(from).resolve(location).toASCIIString().substringBefore('#') }.getOrNull()
        return next?.let(::address) ?: throw FeedError("denied")
    }

    private val client by lazy {
        OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).callTimeout(9, TimeUnit.SECONDS).connectTimeout(5, TimeUnit.SECONDS)
            .dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> {
                    val ips = Dns.SYSTEM.lookup(hostname)
                    if (ips.isEmpty() || !ips.all(::publicAddress)) throw FeedError("denied")
                    return ips
                }
            }).build()
    }

    fun newCall(url: String, article: Boolean): okhttp3.Call {
        val uri = URI(address(url) ?: throw FeedError("denied"))
        // Only a system-selected HTTP CONNECT proxy may be used. The page never supplies a proxy.
        val proxy = ProxySelector.getDefault()?.select(uri)?.firstOrNull() ?: Proxy.NO_PROXY
        val transport = when (proxy.type()) {
            Proxy.Type.DIRECT -> client
            Proxy.Type.HTTP -> {
                // Check the target separately. OkHttp resolves the system proxy itself for CONNECT.
                client.dns.lookup(uri.host)
                client.newBuilder().proxy(proxy).dns(Dns.SYSTEM).build()
            }
            else -> throw FeedError("denied")
        }
        val accept = if (article) "text/html, application/xhtml+xml" else
            "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.1"
        return transport.newCall(Request.Builder().url(url)
            .header("User-Agent", "NoriDroid/2.5 (public feed reader)")
            .header("Accept", accept).build())
    }
}

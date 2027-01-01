package com.noridroid

import java.net.URI

/** Keep in sync with services/serviceEndpoint.ts. A bare host is shorthand for HTTPS. */
internal object ServiceEndpoint {
    // 音频服务使用独立密钥，不能将空地址回退到文字聊天服务。
    fun normalizeVoice(input: String): String {
        require(input.isNotBlank()) { "请填写语音服务地址" }
        return normalize(input)
    }

    fun qwenEnrollment(input: String): String {
        val base = normalizeVoice(input).removeSuffix("/v1").lowercase()
        require(base == "https://dashscope.aliyuncs.com" ||
            Regex("https://[a-z0-9-]+[.]cn-beijing[.]maas[.]aliyuncs[.]com").matches(base)) {
            "复刻音色请使用百炼北京地域的官方地址或工作空间域名"
        }
        return "$base/api/v1/services/audio/tts/customization"
    }

    fun normalize(input: String): String {
        val raw = input.trim().ifEmpty { "https://api.deepseek.com" }
        require(raw.length <= 2048 && raw.all { it.code in 33..126 } &&
            raw.none { it in "?#\\" }) { "接口地址不能带空白、查询参数或片段" }
        val url = if ("://" in raw) raw else "https://$raw"
        val uri = try { URI(url) } catch (_: Exception) { throw IllegalArgumentException("接口地址无效") }
        require(uri.scheme.equals("https", true)) { "接口地址必须使用 HTTPS" }
        require(!uri.host.isNullOrBlank() && uri.rawUserInfo == null && !uri.rawAuthority.endsWith(':') &&
            (uri.port == -1 || uri.port in 1..65535) && '%' !in uri.rawAuthority &&
            !Regex("%(2f|5c)", RegexOption.IGNORE_CASE).containsMatchIn(uri.rawPath) &&
            uri.rawPath.replace("%2e", ".", ignoreCase = true).split('/').none { it == ".." || it == "." }) {
            "接口地址无效，请检查主机和端口"
        }
        val path = uri.rawPath.trimEnd('/').removeSuffix("/chat/completions").trimEnd('/')
        return "https://${uri.rawAuthority}$path"
    }
}

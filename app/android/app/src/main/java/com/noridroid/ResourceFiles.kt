package com.noridroid

import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipFile

/** No java.nio.file calls. All candidate files stay outside the active model/audio trees. */
internal object ResourceFiles {
    private val idPattern = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,79}")
    private val bgm = setOf("bgm_memory.mp3", "bgm1.m4a", "nori_daily_manifold.mp3")
    private val sfx = mapOf("button_click.m4a" to 2113L, "start.m4a" to 19571L, "complete.m4a" to 25127L,
        "return.m4a" to 3824L, "abandon.m4a" to 6394L)
    fun validId(id: String) = idPattern.matches(id) && !id.endsWith(".tmp") && !id.endsWith(".swap")

    fun installed(folder: File, kind: String): Boolean = when (kind) {
        "scene" -> File(folder, "study.webp").isFile
        "model" -> folder.walkTopDown().any { it.isFile && it.name.endsWith(".model3.json", true) }
        "bgm", "sfx" -> (if (kind == "bgm") bgm else sfx.keys).all { File(folder, it).length() > 500 }
        else -> false
    }
    fun child(root: File, path: String): File {
        val name = path.replace('\\', '/').removePrefix("./")
        require(name.isNotEmpty() && name.length <= 768 && ':' !in name && '\u0000' !in name)
        require(name.split('/').none { it == ".." || it.isEmpty() })
        val file = File(root, name).canonicalFile
        require(file.path.startsWith(root.canonicalPath + File.separator))
        return file
    }

    fun copy(input: InputStream, target: File, limit: Long, append: Boolean = false, active: () -> Unit): Long {
        val buffer = ByteArray(65536)
        var size = 0L
        active()
        FileOutputStream(target, append).use { output ->
            while (true) {
                active()
                val count = input.read(buffer)
                if (count < 0) break
                size += count
                require(size <= limit) { "资源超过大小上限" }
                output.write(buffer, 0, count)
            }
            output.fd.sync()
        }
        return size
    }

    fun sha256(file: File, active: () -> Unit): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                active()
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun unpack(file: File, staging: File, kind: String, active: () -> Unit): String {
        require(kind in setOf("model", "sfx", "bgm"))
        require(staging.mkdirs())
        ZipFile(file).use { zip ->
            require(zip.size() in 1..4096)
            val entries = zip.entries().asSequence().filterNot { it.isDirectory }.toList()
            val paths = entries.map { it.name.replace('\\', '/').removePrefix("./") }
            paths.forEach { child(staging, it) }
            val model = if (kind == "model") paths.filter { it.endsWith(".model3.json") }
                .minByOrNull { name -> name.count { it == '/' } } ?: error("缺少模型入口") else ""
            val base = model.substringAfterLast('/').removeSuffix(".model3.json")
            val prefix = model.substringBeforeLast('/', "")
            if (kind == "model") require(base.isNotBlank() && base != "." && base != "..")
            val remainingNames = if (kind == "sfx") sfx.keys else bgm
            var budget = if (kind == "model") 512L shl 20 else 256L shl 20
            for ((i, entry) in entries.withIndex()) {
                active()
                val path = paths[i]
                val relative = if (kind == "model") {
                    if (prefix.isNotEmpty() && !path.startsWith("$prefix/")) continue
                    "$base/" + path.removePrefix("$prefix/")
                } else path.substringAfterLast('/').takeIf { it in remainingNames } ?: continue
                val out = child(staging, relative)
                require(!out.exists() && (out.parentFile!!.isDirectory || out.parentFile!!.mkdirs()))
                require(entry.size in 0..budget && staging.usableSpace > entry.size + 1_048_576)
                val size = zip.getInputStream(entry).use { copy(it, out, budget, active = active) }
                require(size == entry.size)
                budget -= size
            }
            if (kind == "model") validateModel(child(staging, base), base)
            else remainingNames.forEach { name ->
                val sound = child(staging, name)
                require(sound.length() > 500)
                if (kind == "sfx") {
                    val expected = sfx.getValue(name)
                    require(kotlin.math.abs(sound.length() - expected) <= expected / 20)
                }
                val header = ByteArray(12)
                sound.inputStream().use { require(it.read(header) == header.size) }
                if (name.endsWith(".m4a")) require(String(header, 4, 4, Charsets.US_ASCII) == "ftyp")
                else require(String(header, 0, 3, Charsets.US_ASCII) == "ID3" ||
                    (header[0].toInt() == -1 && (header[1].toInt() and 0xe0) == 0xe0))
            }
            return base
        }
    }

    private fun validateModel(root: File, base: String) {
        val entry = child(root, "$base.model3.json")
        require(entry.length() in 1..2_097_152L)
        val assets = JSONObject(entry.readText().removePrefix("\uFEFF")).getJSONObject("FileReferences")
        fun valid(name: String): File = child(root, name).also { require(it.isFile && it.length() > 0) }
        val moc = valid(assets.getString("Moc"))
        val header = ByteArray(4)
        moc.inputStream().use { require(it.read(header) == 4 && String(header, Charsets.US_ASCII) == "MOC3") }
        val textures = assets.getJSONArray("Textures")
        require(textures.length() > 0)
        for (i in 0 until textures.length()) valid(textures.getString(i))
        for (key in listOf("Physics","Pose","UserData","DisplayInfo")) {
            if (assets.has(key) && assets.optString(key).isNotBlank()) valid(assets.getString(key))
        }
        assets.optJSONArray("Expressions")?.let { values ->
            for (i in 0 until values.length()) valid(values.getJSONObject(i).getString("File"))
        }
        assets.optJSONObject("Motions")?.let { motions ->
            for (key in motions.keys()) {
                val group = motions.getJSONArray(key)
                for (i in 0 until group.length()) valid(group.getJSONObject(i).getString("File"))
            }
        }
    }

    /** A reversible rename on one filesystem. Recovery can run again after an interrupted swap. */
    fun recover(target: File, previous: File) {
        val exchange = File(previous.parentFile, previous.name + ".swap")
        if (!target.exists()) {
            val available = if (exchange.exists()) exchange else previous
            if (available.exists()) require(available.renameTo(target))
        }
        if (exchange.exists()) {
            if (previous.exists()) require(previous.deleteRecursively())
            require(exchange.renameTo(previous))
        }
    }

    fun publish(staged: File, target: File, previous: File) {
        require(staged.isDirectory)
        require(target.parentFile!!.isDirectory || target.parentFile!!.mkdirs())
        require(previous.parentFile!!.isDirectory || previous.parentFile!!.mkdirs())
        recover(target, previous)
        if (!target.exists()) { require(staged.renameTo(target)); return }
        val exchange = File(previous.parentFile, previous.name + ".swap")
        require(!exchange.exists() && target.renameTo(exchange))
        if (!staged.renameTo(target)) {
            require(exchange.renameTo(target))
            error("切换失败，已恢复原版")
        }
        if (previous.exists()) require(previous.deleteRecursively())
        require(exchange.renameTo(previous))
    }
}

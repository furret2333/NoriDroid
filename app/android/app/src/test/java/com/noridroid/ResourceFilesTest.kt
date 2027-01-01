package com.noridroid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class ResourceFilesTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun voiceEnrollmentIsScopedToBeijing() {
        val path = "/api/v1/services/audio/tts/customization"
        val workspace = "https://ws-123.cn-beijing.maas.aliyuncs.com"
        assertEquals(workspace + path, ServiceEndpoint.qwenEnrollment("$workspace/v1/"))
        assertEquals("https://dashscope.aliyuncs.com$path", ServiceEndpoint.qwenEnrollment("dashscope.aliyuncs.com"))
        for (url in listOf("http://dashscope.aliyuncs.com", "$workspace.example.org", "https://example.org", "")) {
            assertThrows(IllegalArgumentException::class.java) { ServiceEndpoint.qwenEnrollment(url) }
        }
    }

    private fun archive(vararg entries: Pair<String, String>): File {
        val file = folder.newFile()
        ZipOutputStream(file.outputStream()).use { zip ->
            entries.forEach { (name, data) ->
                zip.putNextEntry(ZipEntry(name))
                zip.write(data.toByteArray())
                zip.closeEntry()
            }
        }
        return file
    }

    private val entry = "包/伴侣.model3.json" to
        """{"FileReferences":{"Moc":"test.moc3","Textures":["textures/0.png"],"Motions":{"Idle":[{"File":"idle.json"}]}}}"""
    private val data = arrayOf("包/test.moc3" to "MOC3-test", "包/textures/0.png" to "texture", "包/idle.json" to "{}")

    @Test fun archiveRequiresModelAndReferencedFilesWithinStaging() {
        val dir = File(folder.root, "staging")
        assertEquals("伴侣", ResourceFiles.unpack(archive(entry, *data), dir, "model") {})
        assertEquals("texture", File(dir, "伴侣/textures/0.png").readText())
        val broken = listOf(
            archive(entry, data[0], data[1]),
            archive(entry, "包/test.moc3" to "invalid", data[1], data[2]),
            archive(entry, *data, "包/../bad" to "outside"),
            archive(entry, *data, "包\\..\\bad" to "outside"),
            archive(entry, *data, "包/./idle.json" to "duplicate"),
            archive(entry.first to entry.second.replace("idle.json", "../outside.json"), *data),
        )
        broken.forEachIndexed { index, file ->
            assertThrows(Exception::class.java) {
                ResourceFiles.unpack(file, File(folder.root, "bad$index"), "model") {}
            }
        }
        assertFalse(File(folder.root, "bad").exists())
    }

    @Test fun networkOrSizeFailureNeverTruncatesActiveFiles() {
        val active = folder.newFolder("old")
        File(active, "content").writeText("keep")
        val partial = folder.newFile("partial")
        assertThrows(IllegalArgumentException::class.java) {
            ResourceFiles.copy("large".byteInputStream(), partial, 1) {}
        }
        assertThrows(IllegalStateException::class.java) {
            ResourceFiles.copy("stop".byteInputStream(), partial, 100) { error("cancelled") }
        }
        assertEquals("keep", File(active, "content").readText())
        assertFalse(ResourceFiles.installed(active, "bgm"))
        assertThrows(Exception::class.java) {
            ResourceFiles.unpack(archive("start.m4a" to "x".repeat(19571)), File(folder.root, "bad"), "sfx") {}
        }
    }

    @Test fun publishRetainsOneVersionAndRecoversBothInterruptedPhases() {
        val target = File(folder.root, "model")
        val previous = File(folder.root, "previous")
        val exchange = File(folder.root, "previous.swap")
        fun stage(name: String) = folder.newFolder(name).also { File(it, "version").writeText(name) }
        fun read(dir: File) = File(dir, "version").readText()
        ResourceFiles.publish(stage("one"), target, previous)
        ResourceFiles.publish(stage("two"), target, previous)
        assertTrue(target.renameTo(exchange))
        ResourceFiles.recover(target, previous)
        assertEquals("two", read(target))
        assertEquals("one", read(previous))
        assertTrue(target.renameTo(exchange))
        assertTrue(stage("three").renameTo(target))
        ResourceFiles.recover(target, previous)
        assertEquals("three", read(target))
        assertEquals("two", read(previous))
        ResourceFiles.publish(previous, target, previous)
        assertEquals("two", read(target))
        assertEquals("three", read(previous))
        assertFalse(exchange.exists())
    }

    @Test fun manifestRejectsArbitraryHostsAndPrivateOrMalformedEntries() {
        fun registry(url: String) = ResourceCatalog(JSONObject().put("origins", JSONArray().put(url)))
        listOf("http://x.test", "https://x.test/path", "https://name@x.test", "https://x.test?key").forEach {
            assertThrows(Exception::class.java) { registry(it) }
        }
        val catalog = registry("https://x.test")
        val item = JSONObject().put("id", "sample").put("kind", "model").put("version", "1")
            .put("license", "test").put("minVersionCode", 10).put("status", "available")
            .put("bytes", 100).put("sha256", "0".repeat(64)).put("dependencies", JSONArray())
        fun parse(row: JSONObject) = catalog.parse(JSONObject().put("schema", 1)
            .put("items", JSONArray().put(row)).toString()).single()
        assertEquals("sample", parse(item).id)
        for ((key, value) in listOf("kind" to "voice", "kind" to "persona", "id" to "../x", "id" to "x.swap",
            "bytes" to 0, "sha256" to "0", "license" to "", "dependencies" to JSONArray().put("sample"))) {
            assertThrows(Exception::class.java) { parse(JSONObject(item.toString()).put(key, value)) }
        }
        assertEquals("import", parse(item.put("kind", "voice").put("status", "import")).status)
    }

    @Test fun endpointAgreesWithWebFormsAndRejectsLegacyNonHttps() {
        assertEquals("https://api.deepseek.com", ServiceEndpoint.normalize(""))
        assertThrows(IllegalArgumentException::class.java) { ServiceEndpoint.normalizeVoice("  ") }
        assertEquals("https://api.fish.audio", ServiceEndpoint.normalizeVoice("api.fish.audio/"))
        assertEquals("https://example.test:8443/v1", ServiceEndpoint.normalize(" example.test:8443/v1/chat/completions/ "))
        assertEquals("https://[::1]:443", ServiceEndpoint.normalize("HTTPS://[::1]:443/"))
        listOf("http://old.test", "https://a@b", "https://x.test:0", "host?", "host#here", "bad host", "host/../v1",
            "host/%2E./v1", "host/%2fv1", "host:65536/v1", "ftp://invalid", "host/%zz").forEach {
            assertThrows(IllegalArgumentException::class.java) { ServiceEndpoint.normalize(it) }
        }
    }
}

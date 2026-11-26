package com.noridroid

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Public-file replicas, coordinated under ChatBridge.FILE_LOCK for every WebView.
 * A commit replaces the inactive replica first. The acknowledged version therefore
 * survives an interrupted overwrite of either direct files or MediaStore streams.
 * Business rules remain in the shared Web service; this class owns publication.
 */
internal class MemoryStoreCoordinator(
    private val read: (String) -> Pair<String, String>,
    private val write: (String, String) -> String,
) {
    private data class Replica(val name: String, val status: String, val raw: String,
        val revision: Long? = null, val unsupported: Boolean = false)
    private data class State(val replicas: List<Replica>, val current: Replica?, val error: String? = null)

    private fun replica(name: String): Replica {
        val (status, raw) = read(name)
        return parseReplica(name, status, raw)
    }

    private fun parseReplica(name: String, status: String, raw: String): Replica {
        if (status != "ok") return Replica(name, status, raw)
        return try {
            val json = JSONObject(raw)
            val schema = json.opt("schemaVersion")
            if (schema != null && (schema !is Number || schema.toDouble() !in listOf(1.0, 2.0))) {
                Replica(name, status, raw, unsupported = true)
            } else {
                val version = json.opt("revision") ?: 0
                val revision = (version as? Number)?.toDouble()
                val arraysValid = listOf("memories", "summaries").any { json.opt(it) is JSONArray } &&
                    listOf("memories", "summaries", "blocks", "deletedBin", "tombstones").all {
                        !json.has(it) || json.opt(it) is JSONArray
                    }
                if (!arraysValid || revision == null || !revision.isFinite() || revision < 0 ||
                    revision % 1.0 != 0.0 || revision > 9_007_199_254_740_990.0) Replica(name, status, raw)
                else Replica(name, status, raw, revision.toLong())
            }
        } catch (_: Exception) { Replica(name, status, raw) }
    }

    private fun state(): State {
        val replicas = listOf(replica(PRIMARY), replica(SECONDARY))
        if (replicas.any { it.unsupported }) return State(replicas, null, "err:schema")
        // An unreadable replica may contain a newer commit; never infer absence.
        if (replicas.any { it.status !in listOf("ok", "missing") }) return State(replicas, null, "err:read")
        val valid = replicas.filter { it.revision != null }
        if (valid.isEmpty()) return State(replicas, null,
            if (replicas.all { it.status == "missing" }) null else "err:corrupt")
        val current = valid.maxBy { it.revision!! }
        if (current.revision!! > 0 && valid.any { it.revision == current.revision && it.raw != current.raw }) {
            return State(replicas, null, "err:diverged")
        }
        return State(replicas, current)
    }

    fun readState(): JSONObject {
        val state = state()
        if (state.error != null) return JSONObject().put("status", "error").put("message", state.error)
        val current = state.current ?: return JSONObject().put("status", "missing").put("content", "")
        return JSONObject().put("status", "ok").put("content", current.raw)
            .put("recovered", current.name != PRIMARY)
    }

    fun dispatchToken(): String {
        val state = state()
        if (state.error != null) return ""
        val raw = state.current?.raw ?: return "missing"
        return MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }

    fun canDispatch(expected: String): Boolean = expected.isNotEmpty() && dispatchToken() == expected

    fun commit(expected: String, content: String): String {
        val state = state()
        if (state.error != null) return state.error
        if ((state.current?.raw ?: "") != expected) return "conflict"
        val next = try { JSONObject(content) } catch (_: Exception) { return "err:invalid" }
        if (next.opt("schemaVersion") != 2 || next.opt("memories") !is JSONArray ||
            next.opt("summaries") !is JSONArray) return "err:schema"
        val revision = next.opt("revision") as? Number ?: return "err:revision"
        if (revision.toDouble() != ((state.current?.revision ?: 0) + 1).toDouble()) return "err:revision"
        // Validate the whole envelope before touching either good replica. Merely
        // checking the required arrays would accept malformed optional arrays and
        // publish a snapshot that our own reader could not load after restart.
        if (parseReplica(PRIMARY, "ok", content).revision == null) return "err:invalid"
        val target = state.replicas.first { it.name != state.current?.name }
        // Keep damaged bytes available for diagnosis/recovery before reusing a slot.
        if (target.status == "ok" && target.revision == null && target.raw.isNotEmpty()) {
            val archived = write("${target.name}.corrupt-${System.currentTimeMillis()}", target.raw)
            if (archived != "ok") return "err:archive"
        }
        val result = write(target.name, content)
        if (result != "ok") return result
        val verified = read(target.name)
        if (verified.first != "ok" || verified.second != content) return "err:verify"
        // Publication succeeded. A mirror failure must not turn a durable commit
        // into an ambiguous failed operation; readers select the highest revision.
        val mirror = state.replicas.first { it.name != target.name }
        write(mirror.name, content)
        return "ok"
    }

    /** Generic backup writes cannot publish a stale WebView snapshot. */
    fun mirror(content: String): String {
        val state = state()
        if (state.error != null) return state.error
        val current = state.current ?: return "err:missing"
        if (current.raw != content) return "conflict"
        val other = state.replicas.first { it.name != current.name }
        return write(other.name, content)
    }

    companion object {
        const val PRIMARY = "memory.json"
        const val SECONDARY = "memory.json.bak"
        fun manages(name: String) = name == PRIMARY || name == SECONDARY
    }
}

package com.noridroid

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Shared by the main and floating WebViews. No prompts, endpoints, keys or binary input. */
internal class UsageLedger private constructor(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "usage-v1.db", null, 2) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE attempts(
            id INTEGER PRIMARY KEY, started INTEGER NOT NULL, kind TEXT NOT NULL, task TEXT NOT NULL,
            plan TEXT NOT NULL, site TEXT, state TEXT NOT NULL, input INTEGER, output INTEGER, cached INTEGER,
            chars INTEGER, bytes INTEGER, seconds REAL)""")
        db.execSQL("CREATE INDEX period ON attempts(started)")
        db.execSQL("CREATE INDEX operation ON attempts(task)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) db.execSQL("ALTER TABLE attempts ADD COLUMN site TEXT")
    }

    data class Tag(val kind: String = "chat", val task: String = UUID.randomUUID().toString())

    // Closing a failed attempt never changes the fate of the foreground request.
    inner class Attempt(private val tag: Tag, private val plan: String, private val chars: Int? = null, private val site: String? = null) {
        private var id = -1L
        private val counts = ContentValues()
        var completed = false
        fun start() {
            if (id >= 0) return
            guarded {
                val v = ContentValues().apply {
                    put("started", System.currentTimeMillis())
                    put("task", tag.task)
                    put("kind", tag.kind)
                    put("plan", plan)
                    if (site != null) put("site", site)
                    put("state", "unknown")
                    if (chars != null) put("chars", chars)
                }
                id = writableDatabase.insertOrThrow("attempts", null, v)
            }
        }
        fun collect(packet: JSONObject) {
            val usage = packet.optJSONObject("usage") ?: return
            fun count(name: String, value: Any?) {
                val n = (value as? Number)?.toLong() ?: return
                if (n >= 0) counts.put(name, n)
            }
            count("input", usage.opt("prompt_tokens") ?: usage.opt("input_tokens"))
            count("output", usage.opt("completion_tokens") ?: usage.opt("output_tokens"))
            count("cached", usage.optJSONObject("prompt_tokens_details")?.opt("cached_tokens")
                ?: usage.optJSONObject("input_tokens_details")?.opt("cached_tokens") ?: usage.opt("prompt_cache_hit_tokens"))
            count("chars", usage.opt("characters"))
            (usage.opt("duration") as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0 }?.let { counts.put("seconds", it) }
        }
        fun finish(cancelled: Boolean = false, bytes: Int? = null) {
            if (id < 0) return
            guarded {
                counts.put("state", if (cancelled) "cancelled" else if (completed) "done" else "failed")
                if (bytes != null) counts.put("bytes", bytes)
                writableDatabase.update("attempts", counts, "id=?", arrayOf(id.toString()))
            }
        }
    }

    @Volatile private var incomplete = false
    private fun guarded(block: () -> Unit) {
        try { block() } catch (_: Exception) { incomplete = true }
    }
    fun count(since: Long): Int = runCatching {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM attempts WHERE started>=? AND kind NOT IN ('feed','speech')",
            arrayOf(since.toString())).use { it.moveToFirst(); it.getInt(0) }
    }.getOrDefault(-1)

    fun report(since: Long, beforeId: Long, task: String? = null): String {
        val rows = JSONArray()
        guarded {
            val where = if (task == null) "started>=? AND id<?" else "task=? AND id<?"
            readableDatabase.query("attempts", null, where,
                arrayOf(task ?: since.toString(), (if (beforeId <= 0) Long.MAX_VALUE else beforeId).toString()),
                null, null, "id DESC", "300").use { c ->
                while (c.moveToNext()) {
                    val row = JSONObject()
                    c.columnNames.forEachIndexed { index, name ->
                        if (!c.isNull(index)) row.put(name, when (name) {
                            "kind", "task", "state", "plan", "site" -> c.getString(index)
                            "seconds" -> c.getDouble(index)
                            else -> c.getLong(index)
                        })
                    }
                    rows.put(row)
                }
            }
        }
        return JSONObject().put("rows", rows).put("incomplete", incomplete).toString()
    }

    companion object {
        @Volatile private var shared: UsageLedger? = null
        fun get(context: Context): UsageLedger = shared ?: synchronized(this) {
            shared ?: UsageLedger(context).also { shared = it }
        }
        fun tag(kind: String, task: String): Tag {
            val category = kind.takeIf { it in setOf("memory", "recall", "diary", "chat", "touch", "vision", "radio") } ?: "chat"
            return if (task.matches(Regex("[a-zA-Z0-9._-]{1,72}"))) Tag(category, task) else Tag(category)
        }
        // A billing site is the HTTPS origin. Paths can contain tenant names or credentials.
        fun siteId(base: String): String? = runCatching {
            val uri = java.net.URI(ServiceEndpoint.normalize(base))
            val origin = uri.host.lowercase() + ":" + (if (uri.port < 0) 443 else uri.port)
            java.security.MessageDigest.getInstance("SHA-256").digest(origin.toByteArray())
                .take(10).joinToString("") { "%02x".format(it) }
        }.getOrNull()

        fun modelPlan(base: String, model: String, apiKey: String? = null): String {
            val site = runCatching { java.net.URI(ServiceEndpoint.normalize(base)).host?.lowercase() }.getOrNull().orEmpty()
            val provider = when (site) {
                "api.deepseek.com" -> "DeepSeek"
                "api.openai.com" -> "OpenAI"
                else -> "兼容服务"
            }
            return plan(provider, model, apiKey)
        }
        fun plan(provider: String, model: String, apiKey: String? = null): String {
            val name = model.trim().takeIf {
                it != apiKey?.trim() && !it.startsWith("sk-", ignoreCase = true) &&
                    it.matches(Regex("[A-Za-z0-9_.-]{1,64}"))
            } ?: "自定义"
            return "$provider · $name"
        }
    }
}

package com.noridroid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MemoryStoreCoordinatorTest {
    private fun store(revision: Long, schema: Int = 2, text: String = "fact-$revision"): String =
        JSONObject().put("schemaVersion", schema).put("revision", revision)
            .put("memories", JSONArray().put(JSONObject().put("id", "m1").put("content", text)))
            .put("summaries", JSONArray()).toString()
    private class ProcessDeath : Error()
    private class Disk {
        val files = mutableMapOf<String, String>()
        val writes = mutableListOf<Pair<String, String>>()
        val failWrites = mutableSetOf<String>()
        val tornWrites = mutableSetOf<String>()
        var readError: String? = null
        var crashBeforeWrite: String? = null
        var failArchive = false
        fun coordinator() = MemoryStoreCoordinator(
            read = { name -> if (readError == name) "error" to ""
                else files[name]?.let { "ok" to it } ?: ("missing" to "") },
            write = { name, content ->
                if (name == crashBeforeWrite) throw ProcessDeath()
                writes.add(name to content)
                when {
                    name in failWrites || (failArchive && ".corrupt-" in name) -> "err:disk"
                    name in tornWrites -> { files[name] = content.take(content.length / 2); "ok" }
                    else -> { files[name] = content; "ok" }
                }
            },
        )
        fun state() = coordinator().readState()
    }
    private val primary = MemoryStoreCoordinator.PRIMARY
    private val secondary = MemoryStoreCoordinator.SECONDARY

    @Test fun queuedSnapshotIsRejectedAfterAnotherWindowCommitsDeletion() {
        val disk = Disk()
        val main = disk.coordinator()
        val bubble = disk.coordinator()
        assertEquals("ok", main.commit("", store(1)))
        val queuedToken = bubble.dispatchToken()
        val sent = mutableListOf<String>()
        val dispatch = { expected: String -> if (bubble.canDispatch(expected)) sent.add(expected) else false }
        val deleted = JSONObject(store(2)).put("memories", JSONArray())
            .put("tombstones", JSONArray().put("m1")).toString()
        assertEquals("ok", main.commit(store(1), deleted))
        assertFalse(dispatch(queuedToken))
        assertTrue(sent.isEmpty())
        assertTrue(dispatch(bubble.dispatchToken()))
        disk.readError = primary
        assertFalse(bubble.canDispatch(sent.single()))
    }

    @Test fun createsSharedReplicasAndRejectsStaleViewWithoutWrites() {
        val disk = Disk()
        assertEquals("missing", disk.state().getString("status"))
        assertEquals("ok", disk.coordinator().commit("", store(1)))
        assertEquals(store(1), disk.files[primary])
        assertEquals(store(1), disk.files[secondary])
        assertEquals("ok", disk.coordinator().commit(store(1), store(2)))
        val writes = disk.writes.size
        assertEquals("conflict", disk.coordinator().commit(store(1), store(3)))
        assertEquals(writes, disk.writes.size)
        assertEquals(store(2), disk.state().getString("content"))
    }
    @Test fun highestValidRevisionSurvivesRestartWithoutReadSideEffects() {
        val disk = Disk()
        disk.files[primary] = store(1)
        disk.files[secondary] = store(2)
        assertEquals(store(2), disk.state().getString("content"))
        assertTrue(disk.state().getBoolean("recovered"))
        assertTrue(disk.writes.isEmpty())
        assertEquals("ok", disk.coordinator().commit(store(2), store(3)))
    }
    @Test fun staleVersionFutureSchemaAndMalformedNextAreRejectedBeforeIo() {
        val disk = Disk()
        disk.files[primary] = store(1)
        for (next in listOf(store(0), store(1, text = "changed"), store(3)))
            assertEquals("err:revision", disk.coordinator().commit(store(1), next))
        assertEquals("err:schema", disk.coordinator().commit(store(1), store(2, schema = 99)))
        assertEquals("err:invalid", disk.coordinator().commit(store(1), "{torn"))
        for (field in listOf("blocks", "deletedBin", "tombstones"))
            assertEquals("err:invalid", disk.coordinator().commit(store(1), JSONObject(store(2)).put(field, "invalid").toString()))
        for (field in listOf("memories", "summaries"))
            assertEquals("err:schema", disk.coordinator().commit(store(1), JSONObject(store(2)).put(field, "invalid").toString()))
        assertEquals(store(1), disk.state().getString("content"))
        assertTrue(disk.writes.isEmpty())
    }
    @Test fun unsafeIntegerRevisionCannotBecomeAnUnreadableCommit() {
        val disk = Disk()
        val prior = store(9_007_199_254_740_990L)
        disk.files[primary] = prior
        assertEquals("err:invalid", disk.coordinator().commit(prior, store(9_007_199_254_740_991L)))
        assertEquals(prior, disk.state().getString("content"))
        assertTrue(disk.writes.isEmpty())
    }
    @Test fun unsupportedSchemaInEitherSlotBlocksFallbackAndWrites() {
        for (future in listOf(primary, secondary)) {
            val disk = Disk()
            disk.files[primary] = store(1)
            disk.files[secondary] = store(1)
            disk.files[future] = store(4, schema = 99)
            assertEquals("err:schema", disk.state().getString("message"))
            assertEquals("err:schema", disk.coordinator().commit(store(1), store(2)))
            assertTrue(disk.writes.isEmpty())
        }
    }
    @Test fun legacyUnversionedAndV1StoresUpgradeWithoutInventingMetadata() {
        for (legacy in listOf("{\"memories\":[]}", "{\"schemaVersion\":1,\"summaries\":[]}")) {
            val disk = Disk()
            disk.files[primary] = legacy
            assertEquals(legacy, disk.state().getString("content"))
            assertEquals("ok", disk.coordinator().commit(legacy, store(1)))
            assertEquals(store(1), disk.state().getString("content"))
        }
    }
    @Test fun unreadableEitherReplicaIsNotMissingAndDoesNotFallBackToStaleCopy() {
        for (unreadable in listOf(primary, secondary)) {
            val disk = Disk()
            disk.files[primary] = store(1)
            disk.files[secondary] = store(2)
            disk.readError = unreadable
            assertEquals("err:read", disk.state().getString("message"))
            assertEquals("err:read", disk.coordinator().commit("", store(3)))
            assertTrue(disk.writes.isEmpty())
        }
    }
    @Test fun failedOrTornInactiveWritePreservesOldAcknowledgedCommit() {
        for (torn in listOf(false, true)) {
            val disk = Disk()
            disk.files[primary] = store(1)
            if (torn) disk.tornWrites.add(secondary) else disk.failWrites.add(secondary)
            assertEquals(if (torn) "err:verify" else "err:disk", disk.coordinator().commit(store(1), store(2)))
            assertEquals(store(1), disk.files[primary])
            assertEquals(store(1), disk.state().getString("content"))
            assertEquals(listOf(secondary), disk.writes.map { it.first })
        }
    }
    @Test fun deathAfterDurableSlotBeforeMirrorRecoversNewCommitOnRestart() {
        val disk = Disk()
        disk.files[primary] = store(1)
        disk.crashBeforeWrite = primary
        try { disk.coordinator().commit(store(1), store(2)); fail("Expected interrupted mirror") }
        catch (_: ProcessDeath) { /* Simulated termination, not a normal IO failure. */ }
        disk.crashBeforeWrite = null
        assertEquals(store(2), disk.state().getString("content"))
        assertEquals("conflict", disk.coordinator().commit(store(1), store(2)))
        assertEquals("ok", disk.coordinator().commit(store(2), store(3)))
    }
    @Test fun failedOrTornMirrorDoesNotInvalidateDurableAcceptedCommit() {
        for (torn in listOf(false, true)) {
            val disk = Disk()
            disk.files[primary] = store(1)
            if (torn) disk.tornWrites.add(primary) else disk.failWrites.add(primary)
            assertEquals("ok", disk.coordinator().commit(store(1), store(2)))
            assertEquals(store(2), disk.files[secondary])
            assertEquals(store(2), disk.state().getString("content"))
        }
    }
    @Test fun damagedSlotIsRetainedOnReadAndArchivedBeforeReuse() {
        val disk = Disk()
        disk.files[primary] = "{torn"
        disk.files[secondary] = store(1)
        assertEquals(store(1), disk.state().getString("content"))
        assertEquals("{torn", disk.files[primary])
        assertTrue(disk.writes.isEmpty())
        assertEquals("ok", disk.coordinator().commit(store(1), store(2)))
        assertTrue(disk.files.entries.any { ".corrupt-" in it.key && it.value == "{torn" })
    }
    @Test fun archiveFailureDoesNotOverwriteTheDamagedOrGoodReplica() {
        val disk = Disk()
        disk.files[primary] = "{torn"
        disk.files[secondary] = store(1)
        disk.failArchive = true
        assertEquals("err:archive", disk.coordinator().commit(store(1), store(2)))
        assertEquals("{torn", disk.files[primary])
        assertEquals(store(1), disk.state().getString("content"))
    }
    @Test fun emptyOrCorruptFilesAreNotSilentlyReinitializedAsMissing() {
        for (damaged in listOf("", "{torn")) {
            val disk = Disk()
            disk.files[primary] = damaged
            assertEquals("err:corrupt", disk.state().getString("message"))
            assertEquals("err:corrupt", disk.coordinator().commit("", store(1)))
            assertEquals(damaged, disk.files[primary])
            assertTrue(disk.writes.isEmpty())
        }
    }
    @Test fun divergedSameVersionReplicasFailClosed() {
        val disk = Disk()
        disk.files[primary] = store(1, text = "left")
        disk.files[secondary] = store(1, text = "right")
        assertEquals("err:diverged", disk.state().getString("message"))
        assertEquals("err:diverged", disk.coordinator().commit(store(1), store(2)))
        assertTrue(disk.writes.isEmpty())
    }
    @Test fun mirrorAcceptsOnlyCurrentBytesAndRepairsAnOlderReplica() {
        val disk = Disk()
        disk.files[primary] = store(1)
        disk.files[secondary] = store(2)
        assertEquals("conflict", disk.coordinator().mirror(store(1)))
        assertTrue(disk.writes.isEmpty())
        assertEquals("ok", disk.coordinator().mirror(store(2)))
        assertEquals(store(2), disk.files[primary])
    }
}

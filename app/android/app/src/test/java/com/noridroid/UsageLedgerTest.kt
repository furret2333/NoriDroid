package com.noridroid

import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

/** Pure label rules only. No database or Android runtime is needed here. */
class UsageLedgerTest {
    @Test fun opaqueTaskIdsGroupRequestsWithoutCarryingContent() {
        val id = "op-1700000000000_a.02"
        for (kind in listOf("chat", "touch", "vision", "memory", "recall", "diary", "radio")) {
            val tag = UsageLedger.tag(kind, id)
            assertEquals(kind, tag.kind)
            assertEquals(id, tag.task)
        }
        assertEquals("chat", UsageLedger.tag("unknown", id).kind)
    }

    @Test fun missingOrNonIdentifierTasksReceiveFreshAnonymousIds() {
        val seen = mutableSetOf<String>()
        for (input in listOf("", "", " ", "今天想听什么", "two words", "a".repeat(73), "https://example.test/task")) {
            val tag = UsageLedger.tag("radio", input)
            assertEquals("radio", tag.kind)
            assertEquals(tag.task, UUID.fromString(tag.task).toString())
            assertTrue(seen.add(tag.task))
        }
    }

    @Test fun providerLabelsOmitTheHostAndPathOfUnrecognizedServices() {
        assertEquals("DeepSeek · model_1", UsageLedger.modelPlan("", "model_1"))
        assertEquals("DeepSeek · model-2.1", UsageLedger.modelPlan("API.DEEPSEEK.COM/v1", "model-2.1"))
        for (url in listOf("https://private.test/v1/custom", "https://api.openai.com.example.test",
            "http://api.deepseek.com", "https://private.test?query=value")) {
            assertEquals("兼容服务 · m", UsageLedger.modelPlan(url, "m"))
        }
    }

    @Test fun sitePartitionUsesOriginOnly() {
        val id = UsageLedger.siteId("https://Private.test/v1")
        assertTrue(requireNotNull(id).matches(Regex("[0-9a-f]{20}")))
        assertEquals(id, UsageLedger.siteId("private.test:443/other"))
        assertNotEquals(id, UsageLedger.siteId("private.test:444"))
        assertNotEquals(id, UsageLedger.siteId("other.test/v1"))
        assertNull(UsageLedger.siteId("https://bad.test/?token=example"))
    }

    @Test fun labelsAllowOnlyShortModelIds() {
        assertEquals("Fish Audio · voice_v2.1", UsageLedger.plan("Fish Audio", " voice_v2.1 "))
        for (model in listOf("", " ", "text body", "user/model", "x".repeat(65), "第一句", "a\nb")) {
            assertEquals("CosyVoice · 自定义", UsageLedger.plan("CosyVoice", model))
        }
    }

    @Test fun currentRequestKeyAndSecretPrefixesAreNeverModelLabels() {
        val fixture = "fixture-only_value"
        for (model in listOf(fixture, "  $fixture ", "sk-example", "SK-Example", "  sK-example  ")) {
            assertEquals("OpenAI · 自定义", UsageLedger.modelPlan("api.openai.com", model, " $fixture "))
            assertEquals("Fish Audio · 自定义", UsageLedger.plan("Fish Audio", model, fixture))
            assertEquals("CosyVoice · 自定义", UsageLedger.plan("CosyVoice", model, " $fixture"))
        }
        assertEquals("DeepSeek · 自定义", UsageLedger.modelPlan("", "Sk-Example"))
        assertEquals("兼容服务 · m1", UsageLedger.modelPlan("proxy.test", "m1", fixture))
    }
}

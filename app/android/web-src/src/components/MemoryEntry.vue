<template>
	<div class="mem-item">
		<span class="mem-tag src" :class="{inferred: actions.isInferred(m)}" :title="actions.PROV_TIP">{{ actions.memProvenance(m) }}</span>
		<span class="mem-text">
			<span v-if="(m.tags ?? []).includes('goal')" class="mem-ico" title="目标">🎯</span>
			<span v-if="(m.tags ?? []).includes('pinned')" class="mem-ico" title="已固定">📌</span>
			{{ m.content }}
		</span>
		<span class="mem-sub">{{ actions.fmtTs(m.createdAt) }}<template v-if="m.decayDays == null"> · 不淡忘</template></span>
		<span v-if="(m.tags ?? []).includes('pinned') && m.retentionBeforePin === undefined" class="mem-sub">原保留期限未知，取消固定后保持当前保留方式</span>
		<button class="mem-op" @click="actions.doTogglePin(m)">{{ actions.isPinnedId(m.id) ? "取消固定" : "固定" }}</button>
		<button class="mem-op" title="暂时停用并保留；手动收起后需点「留下」恢复" @click="actions.doFadeMemory(m)">收起</button>
		<details :id="`memory-source-${m.id}`" class="mem-sub">
			<summary>来源与纠正</summary>
			<div>重要度 {{ m.importance.toFixed(2) }}</div>
			<p v-if="source"><template v-if="'archived' in source">已归档原话片段 · </template>{{ actions.fmtTs(source.ts) }} · {{ source.content }}</p>
			<p v-else>{{ m.sourceKind === 'manual' || m.tags?.includes('goal') ? '手动填写' : '找不到对应的聊天原文' }}</p>
			<button class="mem-op" @click="startRevision(m, false)">记错了</button>
			<button class="mem-op" @click="startRevision(m, true)">现在变了</button>
			<button class="mem-op danger" @click="actions.doDeleteMemory(m)">不再记住</button>
			<form :data-memory-unsaved="!!revision?.text.trim()" v-if="revision?.memory.id === m.id" class="goal-add" @submit.prevent="saveRevision">
				<input v-model="revision.text" maxlength="120" :aria-label="revision.changed ? '现在的情况' : '正确的说法'" :placeholder="revision.changed ? '现在是什么情况？' : '正确的说法（也可以留空）'" />
				<button class="mem-op" type="submit" :disabled="revision.changed && !revision.text.trim()">保存</button>
				<button class="mem-op" type="button" @click="revision = null">取消</button>
			</form>
		</details>
	</div>
</template>

<script setup lang="ts">
import {computed, ref} from "vue"
import type {MemoryItem} from "../services/memory"
import type {MemoryPanelModel} from "../composables/useMemoryPanel"

type EntryActions = Pick<MemoryPanelModel,
	"isInferred" | "PROV_TIP" | "memProvenance" | "fmtTs" | "doTogglePin" | "isPinnedId" |
	"doFadeMemory" | "memorySource" | "doDeleteMemory" | "doReviseMemory">
const {m, actions} = defineProps<{m: MemoryItem; actions: EntryActions}>()
const source = computed(() => actions.memorySource(m))
const revision = ref<{memory: MemoryItem; changed: boolean; text: string} | null>(null)
const startRevision = (memory: MemoryItem, changed: boolean): void => {
	revision.value = {memory, changed, text: ""}
}
const saveRevision = (): void => {
	const item = revision.value
	if (item && actions.doReviseMemory(item.memory, item.text, item.changed)) revision.value = null
}
</script>

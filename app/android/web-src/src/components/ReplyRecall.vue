<template>
	<details ref="disclosure" class="reply-recall" @toggle="toggle">
		<summary>本次带入的记忆</summary>
		<section v-if="receipt" class="memory-library">
			<small>这里只列出随这条回复的请求发送的长期记忆。摘要、画像和目标关怀另计。</small>
			<MemoryEntry v-for="item in receipt.entries" :key="item.id" :m="item" :actions="model" />
			<small v-if="receipt.unavailable">{{ receipt.unavailable }} 条记忆已变化或不可用，无法核对原文。</small>
			<small v-else-if="!receipt.entries.length">这次没有带入长期记忆。</small>
		</section>
		<small v-else>无法核对这条回复。仅可查看本次打开应用后主界面最近的回复。</small>
	</details>
</template>

<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref, shallowRef, watch} from "vue"
import type {MemoryPanelModel} from "../composables/useMemoryPanel"
import type {createReplyRecall} from "../services/memory/replyRecall"
import MemoryEntry from "./MemoryEntry.vue"

type ReadReceipt = ReturnType<typeof createReplyRecall>["read"]
const props = defineProps<{messageId: string; read: ReadReceipt; model: MemoryPanelModel}>()
const disclosure = ref<HTMLDetailsElement>()
const receipt = shallowRef<ReturnType<ReadReceipt>>(null)
const refresh = () => {
	receipt.value = disclosure.value?.open && !document.hidden ? props.read(props.messageId) : null
}
const toggle = () => {
	refresh()
	if (receipt.value?.entries.length) props.model.refreshMemView()
}
watch(() => props.model.memView.memories, refresh)
const events = ["nori-memory-persist", "nori-app-resume", "focus"]
onMounted(() => {
	for (const event of events) window.addEventListener(event, refresh)
	document.addEventListener("visibilitychange", refresh)
})
onBeforeUnmount(() => {
	for (const event of events) window.removeEventListener(event, refresh)
	document.removeEventListener("visibilitychange", refresh)
})
</script>

<style scoped>
.reply-recall { margin-top: 12px; border-top: 1px solid var(--ui-line-c-soft); }
summary { padding: 10px 0 2px; color: var(--accent); font-size: 13px; cursor: pointer; }
small { display: block; margin-top: 6px; color: var(--fg-2); line-height: 1.5; }
</style>

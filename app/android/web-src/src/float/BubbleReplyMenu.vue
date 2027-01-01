<script setup lang="ts">
import {computed, ref, watch, onMounted} from "vue"
import type {ChatControls} from "../composables/useChatControls"
import type {ChatMsg} from "../services/chat"
import {bubbleSegments} from "../services/chat/bubbles"
import {saveContinuationNote, canResumeContinuation} from "../services/chat/continuation"
import {setBookmark} from "../services/chat/bookmarks"
import {attachQuote, openRadioFromFloat, replyCandidate, type ChatQuote} from "../services/chat/replySource"
import type {createReplyRecall} from "../services/memory/replyRecall"

const props = defineProps<{
	tools: ChatControls
	reply?: ChatMsg
	read: ReturnType<typeof createReplyRecall>["read"]
}>()
const emit = defineEmits<{close: []; rewrite: [value: ChatQuote]; resume: []}>()
const segments = computed(() => props.reply ? bubbleSegments(props.reply.content) : [])
const selected = ref(0)
const hasNote = ref(false)
const extra = ref(false)
onMounted(async () => { hasNote.value = await canResumeContinuation() })
watch(selected, () => { extra.value = false; receipt.value = undefined; feedback.value = "" })
const feedback = ref("")
const receipt = ref<ReturnType<typeof props.read>>()
watch(() => props.reply, () => { selected.value = 0; receipt.value = undefined; feedback.value = "" })
function act(action: "copy" | "rewrite" | "radio" | "quote" | "save" | "resume" | "recall") {
	if (!props.reply) return
	try {
		const candidate = replyCandidate(props.reply, selected.value)
		if (action === "copy") { void props.tools.copy(candidate.text); emit("close"); return }
		const source = attachQuote(candidate)
		if (action === "quote") props.tools.quote = source
		if (action === "rewrite") emit("rewrite", source)
		if (action === "radio") openRadioFromFloat(source)
		if (action === "save") { setBookmark(source, true); feedback.value = "已收藏"; return }
		if (action === "resume") {
			feedback.value = saveContinuationNote(source.text, {kind: "message", id: source.messageId, version: source.version}).feedback
			void canResumeContinuation().then(found => { hasNote.value = found })
			return
		}
		if (action === "recall") {
			receipt.value = props.read(source.messageId)
			feedback.value = !receipt.value ? "无法核对这条回复。" :
				receipt.value.unavailable ? "部分记忆已变化，无法核对。" : !receipt.value.entries.length ? "没有带入长期记忆。" : ""
			return
		}
		emit("close")
	} catch (error) { feedback.value = (error as Error).message }
}
function look() {
	emit("close")
	window.dispatchEvent(new Event("nori-open-look"))
}
</script>

<template>
	<div class="bubble-more" role="dialog" aria-label="更多聊天工具" @keydown.esc.stop="emit('close')">
		<button type="button" @click="emit('close')">关闭工具</button>
		<button type="button" @click="emit('close'); tools.menu = 'style'">回应方式 · {{ tools.label }}</button>
		<button v-if="hasNote" type="button" @click="emit('close'); emit('resume')">接着上次</button>
		<button type="button" @click="look">看这里</button>
		<template v-if="reply">
			<h4>本条回复</h4>
			<select v-model="selected" aria-label="选择原句">
				<option v-for="(seg, index) in segments" :key="index" :value="index">{{ seg }}</option>
			</select>
			<button type="button" @click="act('copy')">复制</button>
			<button type="button" @click="act('quote')">引用</button>
			<button type="button" @click="act('save')">收藏</button>
			<button type="button" title="重新回答并保留原回复" @click="act('rewrite')">换个说法</button>
			<button type="button" :aria-expanded="extra" @click="extra = !extra">更多</button>
			<div v-if="extra">
			<button type="button" @click="act('radio')">引用做节目</button>
			<button type="button" @click="act('resume')">留到下次</button>
			<button type="button" @click="act('recall')">本次带入的记忆</button>
			</div>
		</template>
		<p v-if="feedback" role="status">{{ feedback }}</p>
		<p v-for="memory in receipt?.entries" :key="memory.id">{{ memory.content }}</p>
	</div>
</template>

<style scoped>
.bubble-more { position:absolute; inset:44px 4px 4px; z-index: 4; overflow:auto; background:#142138; color:#e7f2ff; padding:6px; border-radius:12px; font-size:13px; overflow-wrap:anywhere; }
button, select { background:#29415d; color:inherit; border:1px solid #ffffff20; padding:5px 8px; border-radius:9px; margin:3px; min-height:34px; }
select { display:block; max-width:95%; }
</style>

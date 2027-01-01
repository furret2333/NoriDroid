<script setup lang="ts">
import {citations, segment, type Citation} from "../services/radio/materials"
import {computed, onBeforeUnmount, onMounted, ref} from "vue"
import type {useRadioComment} from "../composables/useRadioComment"
import type {Topic, FeedReply} from "../services/radio/feed"

const props = defineProps<{
	topic: Topic; replies?: FeedReply[]; comment: ReturnType<typeof useRadioComment>
	commute?: boolean; auto?: boolean
}>()
const links = computed(() => {
	if (!props.replies?.length) return []
	try { return citations(comment.text + "\n" + comment.answer, [segment(props.topic, props.replies)]) }
	catch { return [] }
})
const emit = defineEmits<{locate: [link: Citation]; ended: []; discuss: [text: string]}>()
const panel = ref<HTMLElement>()
const question = ref("")
const {comment} = props
let observer: IntersectionObserver | undefined
let generation = 0
const stop = () => { generation++; comment.stop() }
const visibility = () => { if (document.hidden || window.__noriAppPaused) stop() }
async function play() {
	const ticket = ++generation
	await comment.ask(props.topic, props.replies)
	if (ticket !== generation || !comment.text || comment.error) return
	await comment.listen(props.commute ? props.topic.title + "。" : "", () => {
		if (ticket === generation) emit("ended")
	})
}
function follow() {
	const text = question.value.trim()
	if (!text) return
	stop()
	void comment.ask(props.topic, props.replies, text)
}
function discuss() {
	stop()
	emit("discuss", ["电台选题 · " + props.topic.title, ...(props.replies?.map(r => "回复 #" + r.id + " · " + r.text.slice(0, 360)) ?? []),
		"Nori 的看法 · " + comment.text, question.value].filter(Boolean).join("\n").slice(0, 1800))
}
onMounted(() => {
	document.addEventListener("visibilitychange", visibility)
	window.addEventListener("nori-app-pause", stop)
	if (props.commute) panel.value?.scrollIntoView({block: "nearest"})
	else if (typeof IntersectionObserver !== "undefined" && panel.value) {
		observer = new IntersectionObserver(entries => { if (!entries[0]?.isIntersecting) stop() })
		observer.observe(panel.value)
	}
	if (props.auto) void play()
})
onBeforeUnmount(() => {
	stop()
	comment.clear()
	if (!props.commute && !comment.rememberStyle) comment.style = "轻松"
	observer?.disconnect()
	document.removeEventListener("visibilitychange", visibility)
	window.removeEventListener("nori-app-pause", stop)
})
</script>
<template>
<section ref="panel" class="opinion" aria-live="polite">
	<small>把标题、来源和{{ replies?.length ? '所选 ' + replies.length + ' 条回复' : '卡片导语' }}交给 {{ comment.aiName }}，短评约 1 次文字请求。
		{{ commute ? '试听发送标题与短评' : '试听仅发送短评' }}给 {{ comment.voiceName }}。切走即停。</small>
	<div class="actions">
		<select v-model="comment.style" aria-label="本次解说口吻" :disabled="comment.playing || comment.writing" @change="comment.clear()">
			<option>轻松</option><option>认真</option><option>一句话</option>
		</select>
		<label><input type="checkbox" v-model="comment.rememberStyle">记住口吻</label>
		<button v-if="comment.writing || comment.playing" @click="stop">{{ comment.writing ? '停止生成' : comment.listening ? '暂停朗读' : '取消合成' }}</button>
		<template v-else>
			<button v-if="!comment.text" class="ask" @click="comment.ask(topic, replies)">Nori 怎么看</button>
			<button @click="play">{{ commute ? '听标题与短评' : '只听这条' }}</button>
		</template>
	</div>
	<template v-if="comment.text">
		<strong>Nori 的看法</strong>
		<p>{{ comment.text }}</p>
		<form class="actions" @submit.prevent="follow">
			<input v-model="question" aria-label="追问所选材料" maxlength="300" placeholder="针对这条再问一句" @focus="stop" />
			<button :disabled="!question.trim() || comment.writing">追问 · 1 次</button>
		</form>
		<p v-if="comment.answer">{{ comment.answer }}</p>
		<button v-for="link in links" :key="link.quote" @click="emit('locate',link)">核对原楼 ·「{{ link.quote.slice(0,30) }}」</button>
		<button @click="discuss">带到聊天草稿</button>
	</template>
	<p v-if="comment.error" role="alert">{{ comment.error }}</p>
</section>
</template>
<style scoped>
.opinion { border-left: 2px solid var(--px-cyan); padding: 4px 12px; margin: 14px 0; overflow-wrap: anywhere; }
.opinion small { display: block; color: var(--fg-2); line-height: 1.65; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
strong { color: var(--px-cyan); }
p { line-height: 1.65; white-space: pre-wrap; font-size: 15px; }
input, select { background: var(--px-bg); color: inherit; border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-ctl); padding: 6px; font: inherit; font-size: 13px; }
input { flex: 1; min-width: 90px; }
</style>

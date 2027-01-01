<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from "vue"
import type {useRadioTape} from "../composables/useRadioTape"
import type {useRadioComment} from "../composables/useRadioComment"
import {excerpt, maskNames, verifyDiscussion} from "../services/radio/materials"
import type {Format, Minutes} from "../services/radio/program"
import RadioOpinion from "./RadioOpinion.vue"

const props = defineProps<{
	tape: ReturnType<typeof useRadioTape>; comment: ReturnType<typeof useRadioComment>; format: Format; minutes: Minutes
}>()
const emit = defineEmits<{
	close: []; assemble: []; restore: [format: Format, minutes: Minutes]; source: [url: string, rss?: boolean]; discuss: [text: string]
}>()
const {tape} = props
const selection = computed(() => tape.draft.segments)
const preview = computed(() => selection.value.map(row => excerpt(row, tape.draft.redact)))
const dragged = ref(-1)
const commute = ref(-1)
const continuous = ref(false)
const ready = ref(false)
const waiting = ref(false)
const current = computed(() => selection.value[commute.value])
const instruction = computed(() => {
	switch (tape.draft.mode) {
		case "同一件事的两面": return "从同一事件中各选一条公告和一条讨论，按日期核对出处。"
		case "私人来信": return "先移除公开选材，只用你的来信。请删去真实姓名等私人信息。"
		case "小小剧场": return "把选题或附言改成虚构剧场。作品会标明虚构。"
		default: return "在推荐、收藏或楼层对照里选材。拖动或用箭头排序。"
	}
})
let job: AbortController | undefined
const error = ref("")
function restore() {
	const previous = tape.restore()
	if (previous) emit("restore", previous.format, previous.minutes)
}
function back() {
	if (commute.value < 0) return false
	job?.abort()
	props.comment.clear()
	props.comment.style = "轻松"
	continuous.value = false
	commute.value = -1
	return true
}
defineExpose({back})
async function travel(index: number) {
	if (index < 0 || index >= 3 || selection.value.length !== 3) return
	job?.abort()
	props.comment.clear()
	const call = job = new AbortController()
	commute.value = index
	ready.value = false
	error.value = ""
	waiting.value = true
	try {
		await verifyDiscussion(current.value, call.signal)
		if (!call.signal.aborted) ready.value = true
	} catch { if (!call.signal.aborted) error.value = "原讨论不可用或已修改，无法送播。可跳过此条。" }
	finally { if (call === job) waiting.value = false }
}
function next() {
	if (!continuous.value || document.hidden || window.__noriAppPaused || commute.value >= 2) return
	void travel(commute.value + 1)
}
function pause() {
	if (!document.hidden && !window.__noriAppPaused) return
	continuous.value = false
	props.comment.stop()
	if (waiting.value) back()
}
onMounted(() => {
	tape.inspect()
	document.addEventListener("visibilitychange", pause)
	window.addEventListener("nori-app-pause", pause)
})
onBeforeUnmount(() => {
	job?.abort()
	props.comment.clear()
	props.comment.style = "轻松"
	document.removeEventListener("visibilitychange", pause)
	window.removeEventListener("nori-app-pause", pause)
})
</script>
<template>
<section class="tape" aria-label="节目选材">
	<header>
		<button @click="back() || emit('close')">‹ {{ commute >= 0 ? '返回合辑' : '返回列表' }}</button>
		<strong>{{ commute >= 0 ? '通勤三条 · ' + (commute + 1) + '/3' : '我的合辑 · ' + selection.length + '/6' }}</strong>
	</header>
	<template v-if="commute >= 0 && current">
		<h2>{{ current.topic.title }}</h2>
		<p>{{ current.topic.summary }}</p>
		<small>本次播放三张卡片的标题与短评，不含附言和选中回复。</small>
		<p v-if="waiting">核对原帖中…</p>
		<p v-if="error" role="alert">{{ error }}</p>
		<RadioOpinion v-if="ready" :key="commute" :topic="current.topic" :comment="comment" commute auto
			@ended="next" @discuss="emit('discuss', $event)" />
		<header>
			<button :disabled="commute === 0" @click="travel(commute - 1)">上一条</button>
			<button :aria-pressed="continuous" @click="continuous = !continuous">{{ continuous ? '关闭连播' : '开启连播' }}</button>
			<button :disabled="commute === 2" @click="travel(commute + 1)">下一条</button>
		</header>
	</template>
	<template v-else>
		<label>形式
			<select v-model="tape.draft.mode">
				<option>周末磁带</option><option>同一件事的两面</option><option>私人来信</option><option>小小剧场</option>
			</select>
		</label>
		<p>{{ instruction }}</p>
		<label>节目名<input v-model="tape.title" maxlength="120" :placeholder="tape.name" /></label>
		<label>隐藏姓名或其他词（用逗号分隔）<input v-model="tape.draft.redact" maxlength="200" placeholder="发送前替换成「某人」" /></label>
		<div :class="{pair: tape.draft.mode === '同一件事的两面'}">
			<article v-for="(row, i) in selection" :key="row.key" draggable="true" @dragstart="dragged = i" @dragover.prevent
				@drop.prevent="tape.move(dragged, i)" @dragend="dragged = -1">
				<small>{{ i + 1 }} · {{ preview[i].出处 }} {{ row.topic.published.slice(0, 10) }}</small>
				<h3>{{ preview[i].标题 }}</h3>
				<p>{{ preview[i].选段 || '只有标题' }}</p>
				<p v-for="(reply, j) in row.replies" :key="reply.id">回复 #{{ reply.id }} · {{ preview[i].回复摘录[j] }}</p>
				<header>
					<button :disabled="i === 0" aria-label="向前移" @click="tape.move(i, i-1)">↑</button>
					<button :disabled="i === selection.length-1" aria-label="向后移" @click="tape.move(i, i+1)">↓</button>
					<button v-if="row.topic.url" data-external @click="emit('source', row.topic.url, row.topic.subscription === 'rss')">原文 ↗</button>
					<button @click="tape.remove(i)">移除</button>
				</header>
			</article>
		</div>
		<label>{{ tape.draft.mode === '私人来信' ? '来信正文' : '附言或创作方向' }}
			<textarea v-model="tape.draft.note" maxlength="1200" rows="4" />
		</label>
		<p v-if="tape.draft.note">发送预览 · {{ maskNames(tape.draft.note, tape.draft.redact) }}</p>
		<small>仅在选择制作后发送上面的选材、附言和节目名。草稿和节目会在本机保留原始选材与附言。</small>
		<header>
			<button v-if="tape.stored" @click="restore">恢复草稿</button>
			<button @click="tape.save(format, minutes)">保存草稿</button>
			<button @click="tape.discard()">清除</button>
			<button class="compare" :disabled="!tape.usable" @click="emit('assemble')">选择时长与试听</button>
		</header>
		<p v-if="tape.notice" role="status">{{ tape.notice }}</p>
		<details v-if="selection.length === 3 && !tape.draft.redact.trim()">
			<summary>通勤三条</summary>
			<p>按顺序试听三张原卡的标题和导语。每条约 1 次 {{ comment.aiName }} 短评和 1 次 {{ comment.voiceName }} 合成，默认单条播放。</p>
			<button :aria-pressed="continuous" @click="continuous = !continuous">{{ continuous ? '已开启连播' : '开启连播' }}</button>
			<button @click="travel(0)">播放第一条</button>
		</details>
		<p v-else>选满三条且无替换词时，可使用通勤三条。</p>
	</template>
</section>
</template>
<style scoped>
.tape { font-size: 14px; line-height: 1.65; overflow-wrap: anywhere; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 10px 0; }
header strong { margin-left: auto; color: var(--px-cyan); }
label { display: grid; gap: 5px; margin: 12px 0; }
input, textarea, select { box-sizing: border-box; width: 100%; padding: 10px; font: inherit; color: inherit; background: var(--px-panel); border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-ctl); }
article { background: var(--px-panel); padding: 12px; margin-top: 12px; border-radius: var(--ui-radius-card); }
.pair { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); }
h3, p { margin: 6px 0; }
small { color: var(--fg-2); }
summary { cursor: pointer; color: var(--px-cyan); }
</style>

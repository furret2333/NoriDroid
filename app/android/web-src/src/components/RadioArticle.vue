<script setup lang="ts">
import {nextTick, onBeforeUnmount, onMounted, ref} from "vue"
import {readFeed} from "../services/radio/feedTransport"
import {topicKey, type Topic} from "../services/radio/feed"

const {item} = defineProps<{item: Topic}>()
const emit = defineEmits<{close: []; source: []}>()
const root = ref<HTMLElement>()
const paragraphs = ref<string[]>([])
const loading = ref(true)
const font = ref(18)
const progress = ref(0)
const controller = new AbortController()
const key = topicKey(item)
const storage = "radio.reader.v1"
let area: HTMLElement | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let positions: [string, number][] = []
try {
	const saved = JSON.parse(localStorage.getItem(storage) || "{}")
	if (Number.isInteger(saved.font) && saved.font >= 14 && saved.font <= 26) font.value = saved.font
	if (Array.isArray(saved.positions)) {
		positions = saved.positions.filter((row: unknown) => Array.isArray(row) && typeof row[0] === "string" &&
			Number.isFinite(row[1]) && row[1] >= 0 && row[1] <= 1).slice(-100)
		progress.value = positions.find(row => row[0] === key)?.[1] ?? 0
	}
} catch { /* 旧进度不可读时从顶部开始。 */ }

function save() {
	clearTimeout(timer)
	if (paragraphs.value.length) {
		positions = positions.filter(row => row[0] !== key).slice(-99)
		positions.push([key, progress.value])
	}
	try { localStorage.setItem(storage, JSON.stringify({font: font.value, positions})) } catch { /* 本次仍可阅读 */ }
}
function scroll() {
	if (!area || !paragraphs.value.length) return
	const range = area.scrollHeight - area.clientHeight
	progress.value = range > 0 ? Math.max(0, Math.min(1, area.scrollTop / range)) : 1
	clearTimeout(timer)
	timer = setTimeout(save, 350)
}
async function restore(fraction: number) {
	await nextTick()
	if (!area || !paragraphs.value.length) return
	area.scrollTop = fraction * (area.scrollHeight - area.clientHeight)
	scroll()
}
function resize(step: number) {
	const fraction = progress.value
	font.value += step
	void restore(fraction)
	save()
}
onMounted(async () => {
	area = root.value?.closest<HTMLElement>(".radio-page") ?? null
	if (area) area.scrollTop = 0
	try {
		const rows = await readFeed("article", item.url, controller.signal)
		if (controller.signal.aborted) return
		paragraphs.value = rows.filter((s): s is string => typeof s === "string" && !!s.trim()).slice(0, 500)
	} catch { /* 无法提取时保留导语和外部原文入口，不覆盖旧进度。 */ }
	if (controller.signal.aborted) return
	loading.value = false
	await restore(progress.value)
	area?.addEventListener("scroll", scroll, {passive: true})
})
onBeforeUnmount(() => {
	controller.abort()
	area?.removeEventListener("scroll", scroll)
	area = null
	save()
})
</script>

<template>
<article ref="root" class="reader">
	<div class="reader-tools">
		<button @click="emit('close')">‹ 返回</button>
		<span>{{ paragraphs.length ? Math.round(progress * 100) + '%' : '' }}</span>
		<button aria-label="缩小字号" :disabled="font <= 14" @click="resize(-2)">A−</button>
		<button aria-label="放大字号" :disabled="font >= 26" @click="resize(2)">A＋</button>
		<button data-external @click="emit('source')">原文 ↗</button>
	</div>
	<h2>{{ item.title }}</h2>
	<small>{{ item.source }} · {{ item.published.slice(0, 10) }}</small>
	<div class="copy" :style="{fontSize: font + 'px'}">
		<p v-for="(line, index) in paragraphs" :key="index">{{ line }}</p>
		<template v-if="!paragraphs.length">
			<p v-if="item.summary">{{ item.summary }}</p>
			<small role="status">{{ loading ? '正在读取正文…' : '未能提取正文，可点「原文」在浏览器查看。' }}</small>
		</template>
	</div>
</article>
</template>

<style scoped>
.reader { max-width: 42rem; margin: auto; overflow-wrap: anywhere; }
.reader-tools { display: flex; align-items: center; gap: 5px; background: var(--px-bg); padding: 6px 0; position: sticky; top: 0; z-index: 1; }
.reader-tools span { flex: 1; text-align: center; }
.reader-tools span, small { color: var(--fg-2); font-size: 13px; }
.reader-tools button { padding-inline: 8px; }
h2 { line-height: 1.4; font-size: 21px; margin-bottom: 8px; }
.copy { line-height: 1.85; user-select: text; }
</style>

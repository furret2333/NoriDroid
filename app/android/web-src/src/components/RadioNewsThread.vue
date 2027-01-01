<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, shallowRef} from "vue"
import type {Topic} from "../services/radio/feed"
import {externalArticle, newsBatch, newsItem} from "../services/radio/hackerNews"
import type {useRadioComment} from "../composables/useRadioComment"

const props = defineProps<{topic: Topic; comment: ReturnType<typeof useRadioComment>}>()
const emit = defineEmits<{close: []; source: [url: string]; article: [url: string]}>()
type Item = NonNullable<Awaited<ReturnType<typeof newsItem>>>
const stack = ref<Item[]>([])
const current = computed(() => stack.value[stack.value.length - 1])
const rows = shallowRef<Item[]>([])
const article = computed(() => externalArticle(stack.value[0]?.article))
const error = ref("")
const translation = ref("")
const index = ref(0)
const busy = ref(false)
let job: AbortController | undefined
async function show(target?: Item, append = false) {
	job?.abort()
	props.comment.clear()
	const call = job = new AbortController()
	busy.value = true
	error.value = ""
	if (!append) { translation.value = ""; rows.value = []; index.value = 0 }
	try {
		const item = target ?? await newsItem(props.topic.id!, call.signal)
		if (call.signal.aborted) return
		if (!item) throw Error("原讨论已不可用")
		if (!target) stack.value = [item]
		const ids = item.children.slice(index.value, index.value + 4)
		const {entries, missed} = await newsBatch(ids, call.signal, item.id)
		if (call.signal.aborted) return
		rows.value = rows.value.concat(entries)
		index.value += ids.length
		if (missed) error.value = "部分回复不可核对，已略过"
	} catch (reason) {
		if (!call.signal.aborted) error.value = reason instanceof Error ? reason.message : "读取失败"
	} finally { if (call === job) busy.value = false }
}
function descend(item: Item) {
	if (stack.value.some(row => row.id === item.id)) return
	stack.value.push(item)
	void show(item)
}
function back() {
	if (stack.value.length <= 1) return false
	stack.value.pop()
	void show(current.value)
	return true
}
defineExpose({back})
async function translate() {
	const active = current.value
	const text = await props.comment.translate([active.title, active.text].filter(Boolean).join("\n"))
	if (text && current.value === active) translation.value = text
}
onMounted(() => { void show() })
onBeforeUnmount(() => { job?.abort(); props.comment.clear() })
</script>
<template>
<section>
	<button @click="back() || emit('close')">‹ {{ stack.length > 1 ? '上一级' : '返回列表' }}</button>
	<button data-external @click="emit('source', topic.url)">HN 讨论 ↗</button>
	<button v-if="article" data-external @click="emit('article', article.href)">站外文章 · {{ article.hostname }} ↗</button>
	<h2>{{ topic.title }}</h2>
	<template v-if="current">
		<small>{{ current.type === 'comment' ? '回复 #' + current.id : '原帖' }} · {{ new Date(current.published).toLocaleString() }}</small>
		<p>{{ translation || current.text }}</p>
		<button v-if="translation" @click="translation = ''">切回原文</button>
		<button v-else :disabled="comment.writing" @click="translate">仅翻译当前段 · {{ comment.aiName }} · 1 次</button>
		<p v-if="comment.error" role="alert">{{ comment.error }}</p>
		<article v-for="row in rows" :key="row.id">
			<small>回复 #{{ row.id }} · {{ new Date(row.published).toLocaleString() }}</small>
			<p>{{ row.text }}</p>
			<button @click="descend(row)">展开与翻译 · {{ row.children.length }} 条下级回复</button>
		</article>
		<button v-if="index < current.children.length" :disabled="busy" @click="show(current, true)">再读四条</button>
		<p v-else-if="!busy">这一批直接回复读完了。完整评论树见 HN 讨论页。</p>
	</template>
	<p v-if="busy">正在读取讨论…</p>
	<p v-if="error" role="alert">{{ error }} <button @click="show(current)">重试</button></p>
</section>
</template>
<style scoped>
section { overflow-wrap: anywhere; }
article { border-top: 1px solid var(--ui-line-c-soft); padding-block: 14px; }
button { margin: 4px; }
p { line-height: 1.6; }
small { color: var(--px-cyan); }
</style>

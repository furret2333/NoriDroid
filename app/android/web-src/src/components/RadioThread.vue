<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch} from "vue"
import {FeedError, fetchThread, type FeedReply, type Topic} from "../services/radio/feed"
import type {createReadingLibrary} from "../services/radio/reading"
import type {useRadioComment} from "../composables/useRadioComment"
import type {useRadioTape} from "../composables/useRadioTape"
import {locateCitation, type Citation} from "../services/radio/materials"
import RadioOpinion from "./RadioOpinion.vue"

const props = defineProps<{item: Topic; citation?: Citation; autoCompare?: boolean; reading: ReturnType<typeof createReadingLibrary>; comment: ReturnType<typeof useRadioComment>; tape: ReturnType<typeof useRadioTape>}>()
const emit = defineEmits<{close: []; source: [url: string]; discuss: [text: string]; collect: []}>()
const library = props.reading
const panel = ref<HTMLElement>()
const bar = ref<HTMLElement>()
const loaded = shallowRef<Awaited<ReturnType<typeof fetchThread>>>()
const topic = computed(() => loaded.value?.topic ?? props.item)
const replies = computed(() => loaded.value?.replies ?? [])
const complete = computed(() => !!loaded.value && topic.value.replyCount === replies.value.length)
const tracked = computed(() => library.isTracked(topic.value))
const loading = ref(false)
const error = ref("")
const requested = shallowRef<Citation>()
const citationNotice = ref("")
const highlighted = ref("")
async function locate(link: Citation) {
	back()
	onlyNew.value = onlyAuthor.value = false
	await load(link)
}
const newIds = ref<string[]>([])
const edits = ref<string[]>([])
const removed = ref(0)
const onlyNew = ref(false)
const onlyAuthor = ref(false)
const authorReplies = computed(() => replies.value.filter(reply => reply.byAuthor))
const changed = ref(false)
const chosen = ref<string[]>([])
const comparing = ref(false)
const selected = computed(() => replies.value.filter(reply => chosen.value.includes(reply.id)))
const displayed = computed(() => onlyAuthor.value ? authorReplies.value : onlyNew.value ? replies.value.filter(reply => newIds.value.includes(reply.id)) : replies.value)
const label = (reply: FeedReply) => reply.floor ? "第 " + reply.floor + " 楼" : "回复 #" + reply.id
const date = (stamp: string) => new Date(stamp).toLocaleString("zh-CN", {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false})
let job: AbortController | undefined
let viewport: HTMLElement | null
let settle: ReturnType<typeof setTimeout> | undefined
let previousOffset = 0
let observing = false
let cursor = 0

function record() {
	if (!loaded.value || !tracked.value || comparing.value || !observing) return
	const changes = library.updateThread(topic.value, replies.value, complete.value, loaded.value.deleted)
	const available = new Set(replies.value.map(reply => reply.id))
	newIds.value = library.unread(topic.value).filter(id => available.has(id))
	edits.value = changes.edited
	removed.value = changes.removed.length
}
function toggleTrack() {
	library.toggleTrack(topic.value)
	if (tracked.value) record()
	else {
		onlyNew.value = false
		newIds.value = []
		edits.value = []
		removed.value = 0
	}
}
const replyElements = () => panel.value?.querySelectorAll<HTMLElement>(".reply") ?? []
function jump(id: string, offset = 0) {
	if (!viewport) return
	for (const elem of replyElements()) {
		if (elem.dataset.id !== id) continue
		viewport.scrollTop += elem.getBoundingClientRect().top - (bar.value?.offsetHeight ?? 0) - offset
		break
	}
}
// 只登记停留在可见区的回复。快照里的“新”标记保留到下次打开，阅读时不会突然消失。
function capture(mark: boolean) {
	if (!observing || !loaded.value || !tracked.value || !viewport) return
	const top = bar.value?.offsetHeight ?? 0
	const bottom = viewport.clientHeight - (viewport.querySelector(".mini-player")?.clientHeight ?? 0)
	const seen: string[] = []
	const cards = comparing.value ? panel.value?.querySelectorAll<HTMLElement>(".comparison article") ?? [] : replyElements()
	for (const elem of cards) {
		const rect = elem.getBoundingClientRect()
		if (rect.top >= bottom) break
		if (Math.min(bottom, rect.bottom) - Math.max(top, rect.top) < Math.min(48, rect.height / 2)) continue
		if (!seen.length && !comparing.value) library.setAnchor(topic.value, elem.dataset.id!, Math.round(rect.top - top))
		seen.push(elem.dataset.id!)
	}
	if (mark && !document.hidden && !window.__noriAppPaused) library.markSeen(topic.value, seen)
}
function scrolled() {
	if (document.hidden || window.__noriAppPaused) props.comment.stop()
	clearTimeout(settle)
	settle = setTimeout(() => capture(true), 350)
}
async function load(link?: Citation) {
	if (loading.value || !props.item.id) return
	requested.value = link
	const request = job = new AbortController()
	loading.value = true
	error.value = ""
	highlighted.value = citationNotice.value = ""
	try {
		const result = await fetchThread(props.item.id, request.signal)
		if (request.signal.aborted) return
		chosen.value = []
		changed.value = props.item.title !== result.topic.title || props.item.summary !== result.topic.summary.slice(0, 420)
		loaded.value = result
		// 先让回复节点替换加载提示，再按稳定 ID 找回位置。
		loading.value = false
		observing = true
		record()
		await nextTick()
		const anchor = library.anchor(topic.value)
		if (request.signal.aborted) return
		if (link) {
			const id = locateCitation(link, result.topic, result.replies)
			if (id) {
				highlighted.value = id
				await nextTick()
				if (!request.signal.aborted) jump(id)
			} else citationNotice.value = "原句已修改或本次不可见，未跳转到其他回复。"
		} else if (anchor) jump(anchor.id, anchor.offset)
		if (!link && props.autoCompare && replies.value.length) chooseReplies()
		scrolled()
	} catch (reason) {
		if (!request.signal.aborted) error.value = reason instanceof FeedError ? reason.message : "讨论暂时无法加载"
	} finally {
		if (job === request) loading.value = false
	}
}
function pick(id: string) {
	chosen.value = chosen.value.includes(id) ? chosen.value.filter(item => item !== id) : [...chosen.value, id].slice(-2)
}
function chooseReplies() {
	const batch = displayed.value.filter(row => row.text.length >= 4)
	const list = batch.length >= 2 ? batch : displayed.value
	if (!list.length) return
	const next = list.findIndex((_, i) => !chosen.value.includes(list[(cursor + i) % list.length].id))
	const start = (cursor + Math.max(0, next)) % list.length
	cursor = (start + 2) % list.length
	const first = list[start]
	const rest = list.slice(start + 1).concat(list.slice(0, start))
	const negative = (text: string) => /不|没|算了|反对|还是|放弃/.test(text)
	const other = rest.find(row => negative(row.text) !== negative(first.text)) ?? rest[0]
	chosen.value = other ? [first.id, other.id] : [first.id]
	if (!comparing.value) void compare()
	else props.comment.clear()
}
function collect() {
	props.tape.select(topic.value, selected.value)
	if (props.tape.indexOf(topic.value) >= 0) emit("collect")
}
async function compare() {
	if (!viewport) return
	previousOffset = viewport.scrollTop
	comparing.value = true
	await nextTick()
	if (viewport) viewport.scrollTop = 0
}
function back() {
	if (!comparing.value) return false
	props.comment.clear()
	comparing.value = false
	void nextTick(() => { if (viewport) viewport.scrollTop = previousOffset })
	return true
}
defineExpose({back})
watch([tracked, comparing, onlyNew], scrolled, {flush: "post"})
onMounted(() => {
	viewport = panel.value!.closest<HTMLElement>(".radio-page")
	if (viewport) {
		viewport.scrollTop = 0
		viewport.addEventListener("scroll", scrolled, {passive: true})
	}
	document.addEventListener("visibilitychange", scrolled)
	window.addEventListener("nori-app-pause", props.comment.stop)
	window.addEventListener("nori-app-resume", scrolled)
	void load(props.citation)
})
onBeforeUnmount(() => {
	props.comment.clear()
	capture(false)
	observing = false
	clearTimeout(settle)
	viewport?.removeEventListener("scroll", scrolled)
	document.removeEventListener("visibilitychange", scrolled)
	window.removeEventListener("nori-app-pause", props.comment.stop)
	window.removeEventListener("nori-app-resume", scrolled)
	job?.abort()
})
</script>

<template>
<section ref="panel" class="thread" aria-label="帖子与回复">
	<div ref="bar" class="thread-tools">
		<button class="thread-back" @click="back() || emit('close')">{{ comparing ? '‹ 回到回复' : '‹ 返回列表' }}</button>
		<button v-if="chosen.length && !comparing" class="compare" @click="compare">
			{{ chosen.length === 2 ? '对照看 · 2' : '看这条选段' }}
		</button>
		<button data-external @click="emit('source', topic.url)">原帖 ↗</button>
	</div>
	<small class="origin">V2EX · {{ topic.category }} · {{ date(topic.published) }}</small>
	<h2>{{ topic.title }}</h2>
	<div v-if="comparing" class="comparison">
		<small>在本次 {{ replies.length }} 条里选了 {{ selected.length }} 条，不能代表整帖。</small>
		<p v-if="topic.summary">楼主原帖摘录 · {{ topic.summary.slice(0, 160) }}</p>
		<article v-for="reply in selected" :key="reply.id" :data-id="reply.id">
			<small>{{ label(reply) }} · {{ date(reply.published) }}</small>
			<p>{{ reply.text }}</p>
			<small v-if="reply.text.length >= 1599">长回复仅展示选段，全文请看原帖。</small>
			<button @click="back(); nextTick(() => jump(reply.id))">定位这条回复</button>
		</article>
		<button v-if="displayed.length > 2" @click="chooseReplies">再翻两条</button>
		<button @click="collect">把选段加入合辑</button>
		<button @click="emit('discuss', [topic.title, ...selected.map(row => '回复 #' + row.id + ' · ' + row.text.slice(0, 700))].join('\n'))">聊这里</button>
		<p v-if="tape.notice" role="status">{{ tape.notice }}</p>
		<RadioOpinion :topic="topic" :replies="selected" @locate="locate" :comment="comment" @discuss="emit('discuss', $event)" />
	</div>
	<template v-else>
		<small v-if="changed">与上次展示的片段相比，原帖已修订。</small>
		<p v-if="loaded && topic.summary" class="original">{{ topic.summary }}</p>
		<small v-if="loaded && topic.summary.length >= 7999">正文较长，全文请看原帖。</small>
		<div class="thread-actions">
			<button v-if="displayed.length" @click="chooseReplies">{{ displayed.length === 1 ? '看这条回复' : '挑两条看看' }}</button>
			<button v-if="authorReplies.length" :aria-pressed="onlyAuthor" @click="onlyAuthor = !onlyAuthor; onlyNew = false; chosen = []; comment.clear()">
				{{ onlyAuthor ? '显示所有人' : '只看楼主后续' }}
			</button>
			<button class="track" :aria-pressed="tracked" :disabled="!tracked && !loaded" @click="toggleTrack">
				{{ tracked ? '已追帖' : '追后续' }}
			</button>
			<button class="save" :aria-pressed="library.isSaved(topic)" @click="library.toggleSaved(topic)">
				{{ library.isSaved(topic) ? '已收藏' : '收藏' }}
			</button>
		</div>
		<template v-if="onlyAuthor && authorReplies.length">
			<small>按作者 ID 核对。把下面前两条楼主补充的前 240 字发给 {{ comment.voiceName }} 朗读。</small>
			<button v-if="comment.playing" @click="comment.stop()">停止朗读</button>
			<button v-else @click="comment.listen('楼主补充。', undefined, authorReplies.slice(0, 2).map(row => row.text.slice(0, 240)).join('。'))">只听楼主后续</button>
			<p v-if="comment.error" role="alert">{{ comment.error }}</p>
		</template>
		<p v-if="library.error" role="alert">{{ library.error }}</p>
		<p v-if="loading" role="status">正在读取主题和回复…</p>
		<p v-else-if="error" role="alert">{{ error }} <button @click="load(requested)">重试</button></p>
		<template v-else-if="loaded">
			<p v-if="citationNotice" role="status">{{ citationNotice }}</p>
			<div class="discussion-head">
				<strong>{{ complete ? replies.length + ' 条回复' : '本次读到 ' + replies.length + ' 条' }}</strong>
				<button v-if="newIds.length" class="only-new" :aria-pressed="onlyNew" @click="onlyNew = !onlyNew; onlyAuthor = false; chosen = []; comment.clear()">
					{{ onlyNew ? "显示全部" : "只看新回复" }}
				</button>
			</div>
			<p v-if="tracked" class="changes">
				{{ complete ? '' : '本次发现 ' }}{{ newIds.length }} 条新回复
				<span v-if="edits.length"> · {{ edits.length }} 条已修改</span>
				<span v-if="removed"> · {{ removed }} 条已不可见</span>
			</p>
			<small v-if="loaded.deleted?.length">来源明确标记已删除 · {{ loaded.deleted.length }} 条</small>
			<small v-if="!complete">本次回复不完整，不据此判断删除。更多内容请看原帖。</small>
			<div v-for="reply in displayed" :key="reply.id" :data-id="reply.id" class="reply">
				<div class="reply-top">
					<small>{{ label(reply) }} · {{ date(reply.published) }}
						<b v-if="highlighted === reply.id">引用原楼</b>
						<b v-if="reply.byAuthor">楼主</b>
						<b v-if="newIds.includes(reply.id)">新</b>
						<b v-if="edits.includes(reply.id)">已修改</b>
					</small>
					<button class="pick" :aria-pressed="chosen.includes(reply.id)" @click="pick(reply.id)">
						{{ chosen.includes(reply.id) ? '已选' : '选来对照' }}
					</button>
				</div>
				<p>{{ reply.text }}</p>
				<small v-if="reply.text.length >= 1599">长回复仅展示选段，全文请看原帖。</small>
			</div>
		</template>
	</template>
</section>
</template>

<style scoped>
.thread { overflow-wrap: anywhere; }
.thread-tools, .thread-actions, .reply-top, .discussion-head {
	display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
}
.thread-tools {
	position: sticky; top: 0; z-index: 2; padding: 8px 0;
	background: var(--px-bg); border-bottom: 1px solid var(--ui-line-c-soft); margin-bottom: 14px;
}
.thread-actions { justify-content: flex-start; margin: 12px 0 20px; }
.origin, .changes, .reply b, .comparison small { color: var(--px-cyan); }
.thread h2 { font-size: 21px; margin: 6px 0 14px; line-height: 1.45; }
.thread p { white-space: pre-wrap; line-height: 1.7; font-size: 15px; margin: 8px 0; }
.thread .changes { font-size: 13px; }
.reply { border-top: 1px solid var(--ui-line-c-soft); padding: 14px 0; }
.reply-top small { color: var(--px-grey); font-size: 12px; }
.reply-top b { margin-left: 4px; }
.discussion-head { padding: 14px 0; }
.comparison article {
	background: var(--px-panel); padding: 16px; margin: 12px 0;
	border-radius: var(--ui-radius-card); border: 1px solid var(--ui-line-c);
}
.opinion { border-left: 2px solid var(--px-cyan); padding: 4px 14px; margin: 18px 0; }
.opinion small { display: block; color: var(--fg-2); line-height: 1.55; margin: 0 0 10px; }
.opinion strong { color: var(--px-cyan); }
</style>

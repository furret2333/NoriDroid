<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch} from "vue"
import type {useRadioFeed} from "../composables/useRadioFeed"
import type {useRadioComment} from "../composables/useRadioComment"
import {channelNames, choiceChannels, type Lane} from "../services/radio/catalog"
import {isDiscussion, topicKey, type Topic} from "../services/radio/feed"
import {tastes} from "../services/radio/preferences"
import type {useRadioTape} from "../composables/useRadioTape"
import type {Citation} from "../services/radio/materials"
import RadioArticle from "./RadioArticle.vue"
import RadioThread from "./RadioThread.vue"
import RadioNewsThread from "./RadioNewsThread.vue"
import RadioOpinion from "./RadioOpinion.vue"
import RadioSubscriptions from "./RadioSubscriptions.vue"
import RadioTape from "./RadioTape.vue"
import type {Format, Minutes} from "../services/radio/program"

const props = defineProps<{
	citation?: Citation
	resumeThread?: Topic
	feed: ReturnType<typeof useRadioFeed>; comment: ReturnType<typeof useRadioComment>; interests: string[]
	tape: ReturnType<typeof useRadioTape>; format: Format; minutes: Minutes
}>()
const emit = defineEmits<{
	leaveCitation: []
	make: [topic: Topic]; follow: [word: string]; source: [url: string, rss?: boolean]; article: [url: string]
	assemble: []; daily: [items: Topic[]]; discuss: [text: string]; restore: [format: Format, minutes: Minutes]
}>()
const {feed, tape} = props
const native = !!window.NoriFeed
const opinion = ref("")
const tapeView = ref<InstanceType<typeof RadioTape>>()
const hnView = ref<InstanceType<typeof RadioNewsThread>>()
const {browse, reading} = feed
const lanes: {key: Lane; label: string}[] = [
	{key: "discover", label: "推荐"}, {key: "following", label: "关注"},
	{key: "saved", label: "收藏"},
]
const emptyText = computed(() => {
	if (feed.results) return "这个关键词没有找到播客单集。"
	if (feed.query) return "在这里没找到匹配内容。"
	if (browse.lane === "saved") return "在选题上点「收藏」，下次来这里找。"
	if (browse.lane === "tracking") return "打开一条讨论，点「追后续」就能接着读。"
	if (browse.lane === "following") return "在推荐里关注喜欢的栏目，这里就有内容了。"
	return "这一批看完了。"
})
const date = (value: string | number) => new Date(value).toLocaleDateString("zh-CN", {month: "numeric", day: "numeric"})
const stamp = (value: number) => date(value) + " " + new Date(value).toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit", hour12: false})
const readable = (item: Topic) => native && !!item.url && !isDiscussion(item) && item.channel !== "hn" &&
	(item.subscription === "rss" || !/^https:\/\/(?:podcasts|itunes)\.apple\.com\//i.test(item.url))
const thread = shallowRef<Topic | undefined>(props.citation?.segment.topic ?? props.resumeThread)
const autoCompare = ref(false)
const threadView = ref<InstanceType<typeof RadioThread>>()
const root = ref<HTMLElement>()
const subPanel = ref<InstanceType<typeof RadioSubscriptions>>()
const sourcePanel = ref<HTMLDetailsElement>()
const count = ref(12)
const cards = computed(() => feed.visible.slice(0, count.value))
const busy = computed(() => feed.status.some(item => item.loading))
const problems = computed(() => feed.status.filter(item => item.error || item.empty).length)
const page = () => root.value?.closest<HTMLElement>(".radio-page")
const rows = () => [...(root.value?.querySelectorAll<HTMLElement>(".feed-card") ?? [])]
function rememberList() {
	const scroller = page()
	if (!scroller || thread.value || tape.open) return
	const entries = rows()
	const index = entries.findIndex(row => row.getBoundingClientRect().bottom > 0)
	const row = entries[index]
	feed.savePosition(scroller.scrollTop > 1 && row ? {
		key: row.dataset.key!, offset: row.getBoundingClientRect().top, index, count: count.value,
	} : undefined)
}
async function restoreList() {
	const pos = feed.position()
	const index = pos ? feed.visible.findIndex(item => topicKey(item) === pos.key) : -1
	count.value = pos ? Math.min(Math.max(12, feed.visible.length), Math.max(12, pos.count, index + 1)) : 12
	await nextTick()
	const scroller = page()
	if (!scroller || thread.value || tape.open) return
	scroller.scrollTop = 0
	if (!pos) return
	const entries = rows()
	const row = entries[index < 0 ? Math.min(pos.index, entries.length - 1) : index]
	if (row) scroller.scrollTop += row.getBoundingClientRect().top - pos.offset
}
function lane(key: Lane) {
	opinion.value = ""
	rememberList()
	feed.setLane(key)
	void restoreList()
}
function showThread(item: Topic, compare = false) {
	opinion.value = ""
	autoCompare.value = compare
	feed.holdList()
	rememberList()
	feed.cancelSearch()
	thread.value = item
	if (item.channel === "hn") void nextTick(() => page()?.scrollTo(0, 0))
}
function closeThread() {
	if (props.citation) { emit("leaveCitation"); return }
	if (thread.value) feed.readItem(thread.value)
	thread.value = undefined
	void restoreList()
}
function showTape() {
	rememberList()
	feed.holdList()
	opinion.value = ""
	feed.cancelSearch()
	tape.open = true
	thread.value = undefined
	void nextTick(() => page()?.scrollTo(0, 0))
}
function closeTape() {
	tape.open = false
	void restoreList()
}
function focusItem(item: Topic) {
	const index = feed.visible.findIndex(row => topicKey(row) === topicKey(item))
	count.value = Math.max(count.value, index + 1)
	void nextTick(() => rows()[index]?.scrollIntoView({block: "center"}))
}
function back() {
	if (tape.open) {
		if (!tapeView.value?.back()) closeTape()
	} else if (thread.value) {
		if (!(hnView.value?.back() || threadView.value?.back())) closeThread()
	} else if (sourcePanel.value?.open) sourcePanel.value.open = false
	else if (subPanel.value?.back()) return true
	else if (opinion.value) opinion.value = ""
	else if (feed.results || feed.searching) feed.resetSearch()
	else if (feed.query) feed.filter("")
	else return false
	return true
}
defineExpose({back, thread, showThread})
function updateList() {
	rememberList()
	feed.applyUpdates()
	void restoreList()
}
function order() {
	browse.chronological = !browse.chronological
	feed.savePosition()
	count.value = 12
}
function more() {
	if (thread.value || tape.open) return
	if (count.value < feed.visible.length) count.value += 12
	if (count.value >= feed.visible.length && feed.canPage) void feed.prefetch()
}
function onScroll() {
	const area = page()
	if (area && area.scrollTop > 1) feed.holdList()
	if (area && area.scrollHeight - area.scrollTop - area.clientHeight < 450) more()
}
watch(() => [feed.query, feed.results], () => { count.value = 12 }, {flush: "sync"})
onMounted(() => {
	if (!props.citation) feed.enter()
	tape.inspect()
	page()?.addEventListener("scroll", onScroll, {passive: true})
	void restoreList()
})
onBeforeUnmount(() => {
	rememberList()
	page()?.removeEventListener("scroll", onScroll)
	feed.leave()
})
</script>

<template>
<section ref="root" class="newsroom" aria-label="电台逛逛">
	<RadioTape v-if="tape.open" ref="tapeView" :tape="tape" :format="format" :minutes="minutes" :comment="comment"
		@close="closeTape" @source="(url, rss) => emit('source', url, rss)" @discuss="emit('discuss', $event)" @assemble="emit('assemble')"
		@restore="(format, minutes) => emit('restore', format, minutes)" />
	<RadioNewsThread v-else-if="thread?.channel === 'hn'" ref="hnView" :topic="thread" :comment="comment"
		@close="closeThread" @source="emit('source', $event)" @article="emit('article', $event)" />
	<RadioArticle v-else-if="thread && readable(thread)" :item="thread" @close="closeThread"
		@source="emit('source', thread.url, thread.subscription === 'rss')" />
	<RadioThread v-else-if="thread" ref="threadView" :item="thread" :citation="citation" :auto-compare="autoCompare" :reading="reading" :comment="comment" :tape="tape"
		@close="closeThread" @source="emit('source', $event)" @discuss="emit('discuss', $event)" @collect="showTape" />
	<template v-else>
		<div class="channels">
			<button v-for="entry in lanes" :key="entry.key" :aria-pressed="browse.lane === entry.key"
				@click="lane(entry.key)">{{ entry.label }}</button>
			<button v-if="browse.lane === 'tracking'" aria-pressed="true">追帖</button>
			<button class="sync" :disabled="busy" @click="feed.refresh(); feed.subscriptions.refresh(true)">{{ busy ? "更新中" : "↻ 刷新" }}</button>
		</div>
		<form role="search" @submit.prevent>
			<input :value="feed.query" type="search" aria-label="本地筛选" placeholder="筛选标题、来源或栏目" maxlength="100"
				@input="feed.filter(($event.target as HTMLInputElement).value)" />
			<button v-if="feed.searching" type="button" @click="feed.cancelSearch()">取消检索</button>
			<button v-else-if="feed.results" type="button" @click="feed.resetSearch()">回到本地</button>
			<button v-else-if="feed.query.trim()" type="button" @click="feed.search()">联网搜播客</button>
		</form>
		<div class="source-row">
			<details ref="sourcePanel" class="sources">
				<summary :class="{warn: problems}">来源与偏好 · {{ problems ? problems + ' 项未更新' : busy ? '正在读取' : feed.status.length + ' 个栏目' }}</summary>
				<div v-for="item in feed.status" :key="item.key" class="source-state" :data-channel="item.key">
					<div>
						<b>{{ item.name }}</b>
						<span>{{ item.loading ? "正在更新…" : item.error || (item.empty ? "本次暂无条目" : item.cached ? "本机缓存" : "已更新") }}</span>
						<small v-if="item.updated">最近取材 {{ stamp(item.updated) }}{{ item.cached ? " · 保留缓存" : "" }}</small>
						<small v-else-if="item.cached">旧版缓存 · 时间未知</small>
						<small v-if="item.retryAt">{{ stamp(item.retryAt) }} 后可重试</small>
					</div>
					<button :disabled="item.loading || !!item.retryAt" @click="feed.refresh([item.key])">{{ item.error ? "重试" : "更新" }}</button>
				</div>
			<button v-if="!feed.results && ['discover','following'].includes(browse.lane)" class="order" @click="order">
				{{ browse.chronological ? '按时间 ▾' : '混合推荐 ▾' }}
			</button>
				<button :aria-pressed="browse.lane === 'tracking'" @click="lane('tracking'); sourcePanel && (sourcePanel.open = false)">查看追帖</button>
				<div v-if="native" class="choices">
					<b>添加频道</b>
					<button v-for="name in choiceChannels" :key="name" :aria-pressed="feed.taste.extra.includes(name)" @click="feed.switchChannel(name)">
						{{ channelNames[name] }}
					</button>
					<p>开启后联网读取对应公开目录。英文频道会从 Firebase 取榜单和前八条，点开讨论再读评论。</p>
				</div>
				<div class="choices">
					<button :aria-pressed="feed.taste.hideRead" @click="feed.toggleRead()">隐藏已读</button>
					<button v-for="item in feed.taste.muted" :key="'mute-' + item" @click="feed.toggle('muted', item)">解除屏蔽 · {{ item }}</button>
					<button v-for="item in feed.taste.less" :key="'less-' + item" @click="feed.toggle('less', item)">恢复推荐 · {{ item }}</button>
					<button v-for="item in feed.taste.follow" :key="'follow-' + item" @click="feed.toggle('follow', item)">取消来源关注 · {{ item }}</button>
				</div>
			</details>
			<button class="order" @click="showTape">合辑 {{ tape.draft.segments.length || (tape.stored ? '· 草稿' : '＋') }}</button>
		</div>
		<RadioSubscriptions v-if="native" ref="subPanel" :subs="feed.subscriptions" @changed="updateList"
			@browse="name => { lane('following'); feed.applyUpdates(); feed.filter(name) }" />
		<details v-if="feed.daily.length && browse.lane === 'discover' && !feed.query && !feed.results" class="daily">
			<summary>Nori 每日精选 · {{ feed.daily.length }} 条</summary>
			<p v-for="item in feed.daily" :key="topicKey(item)">{{ date(item.published) }} · {{ item.source }} ｜ {{ item.title }}</p>
			<button @click="emit('daily', feed.daily)">生成今日电台 ›</button>
			<small>近七天选材 · 下一步确认写稿或配音</small>
		</details>
		<div v-if="browse.lane === 'discover' && !feed.query && !feed.results" class="bookmark">
			<button @click="feed.nextTaste()">Nori 的书签 · {{ tastes[feed.taste.taste] }} ↻</button>
			<button v-if="feed.pick" @click="focusItem(feed.pick.topic)">这句让我停了一下 · {{ feed.pick.detail }} ›</button>
			<small v-else>本批还没发现合适的，换个口味试试。</small>
		</div>
		<div role="status" class="meta">
			<span v-if="feed.results">Apple 播客目录 · {{ feed.results.length }} 条结果</span>
			<span v-else-if="feed.notice">{{ feed.notice }}</span>
			<span v-else-if="feed.query.trim()">当前仅筛选本地。联网搜索会把关键词发给 Apple。</span>
			<span v-else-if="browse.lane === 'tracking'">点开讨论，检查新回复并继续上次阅读。</span>
			<span v-if="reading.error || feed.storageError" class="warn">{{ reading.error || feed.storageError }}</span>
			<span v-if="tape.notice">{{ tape.notice }}</span>
			<button v-if="feed.canUndo" @click="feed.undoPreference()">撤销上次偏好</button>
		</div>
		<button v-if="feed.pending && !feed.results && ['discover','following'].includes(browse.lane)" class="updates" @click="updateList">
			有新内容，点此更新列表 ↑
		</button>
		<p v-if="!cards.length" class="empty">{{ emptyText }}</p>
		<div class="feed-list">
			<article v-for="item in cards" :key="topicKey(item)" class="feed-card" :data-key="topicKey(item)">
				<div class="card-top">
					<small>{{ item.url ? item.source : '本机 · 常青选题' }}
						<time v-if="item.published" :datetime="item.published"> · {{ date(item.published) }}</time>
						<template v-if="feed.subscriptions.unread.has(topicKey(item))"> · 新</template>
						<template v-if="item.channel && !feed.fresh.has(item.channel) && !feed.results"> · 缓存</template>
					</small>
				</div>
				<h3>
					<button v-if="isDiscussion(item) || item.channel === 'hn'" class="headline" @click="showThread(item)">{{ item.title }}</button>
					<button v-else-if="readable(item)" class="headline article-link" @click="showThread(item)">{{ item.title }} <small>阅读 ›</small></button>
					<template v-else>{{ item.title }}</template>
				</h3>
				<details v-if="item.channel === 'douban' && item.summary"><summary>影评导语 · 可能含剧透</summary>{{ item.summary }}</details>
				<p v-else-if="item.summary">{{ ['sspai','gcores','ifanr','solidot'].includes(item.channel ?? '') ? "据导语 · " : "" }}{{ item.summary }}</p>
				<footer>
					<button v-if="isDiscussion(item) || item.channel === 'hn'" class="read" @click="showThread(item)">
						{{ item.replyCount == null ? '看讨论' : '看讨论 · ' + item.replyCount + ' 条回复' }}
						<template v-if="reading.unread(item).length"> · {{ reading.unread(item).length }} 条新</template> ›
					</button>
					<button v-else class="make" @click="emit('make', item)">做节目</button>
					<button class="save" :aria-pressed="reading.isSaved(item)" @click="reading.toggleSaved(item)">
						{{ reading.isSaved(item) ? "已收藏" : "收藏" }}
					</button>
				</footer>
				<details class="card-more">
					<summary>更多与来源</summary>
				<div class="choices">
					<button v-if="item.url" data-external @click="emit('source', item.url, item.subscription === 'rss'); feed.readItem(item)">{{ item.channel === 'hn' ? '讨论页' : '原文' }} ↗</button>
					<button class="follow" :aria-pressed="interests.includes(item.category)" @click="emit('follow', item.category)">
						{{ interests.includes(item.category) ? "✓" : "+" }} {{ item.category }}
					</button>

					<button v-if="isDiscussion(item) && (item.replyCount ?? 0) > 1" @click="showThread(item, true)">挑两条看看</button>
					<button v-if="!isDiscussion(item)" @click="opinion = opinion === topicKey(item) ? '' : topicKey(item)">{{ opinion === topicKey(item) ? '收起短评' : 'Nori 怎么看' }}</button>
					<button :aria-pressed="tape.indexOf(item) >= 0" @click="tape.select(item)">{{ tape.indexOf(item) >= 0 ? '移出合辑' : '加入合辑' }}</button>
					<button @click="emit('discuss', [item.title, item.summary.slice(0, 420), item.url].filter(Boolean).join('\n'))">聊这里</button>
					<details>
						<summary>为什么看见</summary>
						<p>{{ feed.reason(item) }}</p>
						<button v-if="!item.subscription" @click="feed.toggle('follow', item.source)">{{ feed.taste.follow.includes(item.source) ? '取消来源关注' : '关注来源' }}</button>
						<button @click="feed.toggle('less', item.category)">{{ feed.taste.less.includes(item.category) ? '恢复推荐' : '少看这类' }}</button>
						<button @click="feed.toggle('muted', item.source)">屏蔽来源</button>
						<button @click="feed.toggle('seen', topicKey(item))">{{ feed.taste.seen.includes(topicKey(item)) ? '标为未读' : '标为已读' }}</button>
					</details>
				</div>
				</details>
				<RadioOpinion v-if="opinion === topicKey(item)" :topic="item" :comment="comment" @discuss="emit('discuss', $event)" />
			</article>
		</div>
		<button v-if="cards.length < feed.visible.length" class="more" @click="more">再看一批</button>
		<button v-else-if="feed.canPage" class="more" :disabled="feed.loadingMore" @click="more">{{ feed.loadingMore ? "正在读取…" : "继续看 Godot 更新" }}</button>
		<p v-else-if="cards.length" class="end">本批已到底 · 单批来源可刷新查看更新</p>
	</template>
</section>
</template>

<style scoped src="./radioFeed.css"></style>

<style scoped>
.card-more summary { cursor: pointer; color: var(--fg-2); font-size: 13px; padding: 12px 0; }
.feed-card footer .save[aria-pressed=true] { color: #ffda96; animation: saved .3s ease-out; }
@keyframes saved { 50% { scale: 1.08; } }
</style>

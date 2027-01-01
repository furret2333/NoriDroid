<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type UnwrapNestedRefs} from "vue"
import type {useRadio, RadioView as View} from "../composables/useRadio"
import {externalArticle} from "../services/radio/hackerNews"
import {segment, type Tape, type Citation} from "../services/radio/materials"
import RadioLanding from "./RadioLanding.vue"
import RadioFeed from "./RadioFeed.vue"
import RadioBooth from "./RadioBooth.vue"
import RadioIdeaChat from "./RadioIdeaChat.vue"
import RadioPlayerView from "./RadioPlayerView.vue"
import RadioStudioView from "./RadioStudioView.vue"
import RadioArchiveView from "./RadioArchiveView.vue"
import RadioTuneView from "./RadioTuneView.vue"
import {isFeedLink, type Topic} from "../services/radio/feed"
import {clock, formatMeta, isEpisodeReady, sections, type Episode, type Format} from "../services/radio/program"

const props = defineProps<{
	radio: UnwrapNestedRefs<ReturnType<typeof useRadio>>; sourceChat?: string; audioInterrupted?: boolean; silent?: boolean; focusQuiet?: boolean; quietMode?: string
}>()
const emit = defineEmits<{unsilence: []; releaseFocus: []; disableQuiet: []; close: []; source: [url: string]; feedback: []; discuss: [text: string]; returnChat: [id: string]; resumeAudio: []}>()

const radio = props.radio
const restore = radio.resumeView
const pageEl = ref<HTMLElement>()
const citation = ref<Citation>()
function locate(link: Citation) {
	radio.tape.open = false
	citation.value = link
	open("feed")
}
const feedView = ref<InstanceType<typeof RadioFeed>>()
const tab = ref<View>(
	radio.job
		? (["Nori 正在听", "正在整理灵感"].includes(radio.job) ? "home" : radio.job.includes("选题") ? "direct" : "studio")
		: restore?.tab ?? (radio.active ? "listen" : "landing"),
)
watch(tab, (view, previous) => {
	if (view !== "feed") citation.value = undefined
	if (previous === "listen" && view !== "listen" && radio.previewing) radio.pause()
	if (pageEl.value) pageEl.value.scrollTop = 0
}, {flush: "post"})
watch(() => radio.seedVersion, () => {
	if (!radio.job) tab.value = "home"
})
const {ideas} = radio
const custom = ref("")
const fromChat = ref(false)
const origin = ref<View>("landing")
const listenOrigin = ref<View>("landing")
watch(tab, (next, previous) => {
	if (next === "listen" && (previous === "landing" || previous === "home" || previous === "archive")) listenOrigin.value = previous
})
const daily = ref<Tape>()
const fromTape = ref(restore?.fromTape ?? false)
const source = ref<Topic | undefined>(restore?.source)
function rememberView() {
	if (!radio.job) radio.resumeView = {tab: tab.value, scroll: pageEl.value?.scrollTop, thread: feedView.value?.thread, fromTape: fromTape.value, source: source.value}
}
function discuss(text: string) {
	rememberView()
	radio.pause()
	emit("discuss", text.slice(0, 1800))
}
function article(raw: string) {
	const target = externalArticle(raw)
	if (target && window.confirm("即将离开 HN 讨论页，在系统浏览器打开 " + target.hostname + " 的文章。继续吗？")) emit("source", target.href)
}

const instructions = computed(() => radio.selected)
const step = computed(() => ["home", "feed", "direct"].includes(tab.value) ? 0 : ["confirm", "studio"].includes(tab.value) ? 1 : 2)
const showBooth = computed(() => tab.value === "home" || (tab.value === "listen" && !!instructions.value))

const activeFormat = computed<Format>(() => (tab.value === "listen" && instructions.value ? instructions.value.format : radio.format))
const activeMeta = computed(() => formatMeta[activeFormat.value])
const boothSubtitle = computed(() => {
	if (tab.value === "listen" && instructions.value) {
		return radio.currentChapter ? `正在播出 · ${radio.currentChapter.title}` : instructions.value.title
	}
	return radio.active && instructions.value ? `后台播出 · ${instructions.value.title}` : activeMeta.value.tagline
})

const showMiniPlayer = computed(() =>
	tab.value !== "landing" && tab.value !== "listen" && !radio.previewing && !!instructions.value && isEpisodeReady(instructions.value) && (radio.active || instructions.value.position > 0),
)

const choose = (text: string) => {
	origin.value = tab.value
	fromChat.value = false
	fromTape.value = false
	source.value = undefined
	radio.title = text.trim()
	radio.cards = []
	tab.value = "confirm"
}
const open = (view: View) => {
	if (view === "feed" && tab.value === "feed") feedView.value?.back()
	radio.message = ""
	radio.cards = []
	tab.value = view
}
const openSource = (url: string, rss = false) => {
	if (rss) {
		const link = externalArticle(url)
		if (link && window.confirm("在系统浏览器打开订阅原文？\n" + link.hostname)) emit("source", link.href)
		return
	}
	if (isFeedLink(url)) emit("source", url)
	else radio.message = "无法核对这条原文链接"
}
const native = window as Window & {__noriRadioBack?: () => boolean}
function back() {
	if (!pageEl.value?.getClientRects().length) return false
	if (tab.value === "feed" && feedView.value?.back()) return true
	if (radio.job || tab.value === "landing") emit("close")
	else if (["home", "feed", "archive"].includes(tab.value)) open("landing")
	else if (tab.value === "confirm") open(origin.value)
	else if (tab.value === "listen") open(listenOrigin.value)
	else open("home")
	return true
}
const resumeThread = ref(restore?.thread)
watch(tab, () => { resumeThread.value = undefined })
onMounted(() => {
	native.__noriRadioBack = back
	radio.resumeView = undefined
	if (restore?.scroll && restore.tab !== "feed") void nextTick(() => pageEl.value?.scrollTo(0, restore.scroll!))
})
async function readTopic(item: Topic) {
	open("feed")
	await nextTick()
	feedView.value?.showThread(item)
}
onBeforeUnmount(() => {
	if (radio.previewing) radio.pause()
	if (native.__noriRadioBack === back) delete native.__noriRadioBack
})
const make = (topic: Topic) => {
	origin.value = tab.value
	fromChat.value = false
	fromTape.value = false
	radio.title = topic.title
	radio.minutes = 3
	radio.format = "好奇研究所"
	source.value = topic.url ? topic : undefined
	tab.value = "confirm"
}
function assemble(picks?: Topic[]) {
	origin.value = "feed"
	if (!picks && !radio.tape.usable) return
	daily.value = picks ? {mode: "今日电台", segments: picks.map(item => segment(item)), note: "", redact: ""} : undefined
	fromChat.value = false
	fromTape.value = true
	source.value = undefined
	radio.title = picks ? "Nori 今日电台 · " + new Date().toLocaleDateString("zh-CN") : radio.tape.name
	if (picks) radio.format = "好奇研究所"
	else if (radio.tape.draft.mode === "小小剧场") radio.format = "小小剧场"
	else if (radio.format === "小小剧场") radio.format = "深夜电台"
	tab.value = "confirm"
}
const feedback = (event: MouseEvent) => {
	if ((event.target as Element)?.closest("button:not(:disabled):not([data-external])")) emit("feedback")
}
const confirmIdea = (textOnly = false, pilot = false) => {
	if (radio.job || !ideas.proposal?.title.trim() || !ideas.proposal.summary.trim()) return
	source.value = undefined
	fromTape.value = false
	fromChat.value = true
	radio.title = ideas.proposal.title.trim()
	void produce(textOnly, pilot)
}
const produce = async (textOnly = false, pilot = false) => {
	const previous = radio.selected?.id
	tab.value = "studio"
	await radio.produce(undefined, source.value, fromChat.value ? ideas.proposal?.summary.trim() : undefined,
		textOnly, pilot, fromTape.value ? daily.value ?? radio.tape.draft : undefined)
	const created = radio.selected && radio.selected.id !== previous
	if (created && fromChat.value) {
		ideas.reset()
		fromChat.value = false
	}
	tab.value = created ? "listen" : fromChat.value ? "home" : "confirm"
}
const resumeEpisode = (item: Episode) => {
	radio.select(item)
	tab.value = "listen"
	void radio.start()
}
const openArchiveEpisode = (item: Episode) => {
	radio.select(item)
	tab.value = "listen"
}
const replayArchiveEpisode = (item: Episode) => {
	radio.select(item)
	tab.value = "listen"
	void radio.start(0)
}
const remakeArchiveEpisode = (item: Episode) => {
	radio.format = item.format
	radio.minutes = item.minutes
	choose(item.title)
}
const addCustomInterest = () => {
	const word = custom.value.trim()
	if (word && !radio.interests.includes(word)) radio.toggleInterest(word)
	custom.value = ""
}
</script>

<template>
<section
	ref="pageEl"
	class="radio-page"
	:class="{broadcast: showBooth, 'has-mini': showMiniPlayer}"
	@click="feedback"
	@touchstart.stop
	@touchmove.stop
	@touchend.stop
	@touchcancel.stop
	aria-label="Nori 电台"
>
	<header class="radio-header">
		<div class="brand">
			<img :src="'./icons/dock-radio.svg'" alt="" />
			<div class="brand-text">
				<h1>Nori 电台</h1>
				<span class="brand-freq" :class="{live: radio.active}">FM {{ activeMeta.freq }} · {{ radio.active ? '正在播出' : activeMeta.callsign }}</span>
			</div>
		</div>
		<button class="close-btn" :aria-label="tab === 'landing' || radio.job ? '关闭电台' : '返回'" @click="back">{{ tab === 'landing' || radio.job ? '✕' : '‹' }}</button>
	</header>

	<RadioBooth
		v-if="showBooth"
		:playing="radio.state === 'playing'"
		:buffering="radio.state === 'buffering'"
		:freq="activeMeta.freq"
		:callsign="activeMeta.callsign"
		:subtitle="boothSubtitle"
		:tone="activeMeta.tone"
	/>

	<main>
		<div v-if="silent" role="status" class="audio-interruption">
			两窗回复与朗读已暂停，电台暂不播放。
			<button @click="emit('unsilence')">恢复两窗回复与朗读</button>
		</div>
		<div v-else-if="audioInterrupted" role="status" class="audio-interruption">
			声音已中断，节目需手动续播。
			<button type="button" @click="emit('resumeAudio')">恢复声音</button>
		</div>
		<div v-else-if="focusQuiet" role="status" class="audio-interruption">
			专注计时暂停了电台。<button @click="emit('releaseFocus')">解除本轮静音</button>
		</div>
		<div v-else-if="radio.quiet()" role="status" class="audio-interruption">
			{{ quietMode === "auto" ? "夜间安静时段" : "安静模式" }}暂停了电台。
			<button @click="emit('disableQuiet')">{{ quietMode === "auto" ? "关闭自动安静模式" : "关闭安静模式" }}</button>
		</div>
		<button v-if="sourceChat && !radio.job" @click="rememberView(); emit('returnChat', sourceChat)">‹ 回到聊天原句</button>
		<nav v-if="!radio.job && tab !== 'landing'" class="radio-nav" aria-label="电台栏目">
			<button @click="open('landing')">首页</button>
			<button class="browse" :aria-current="tab === 'feed' ? 'page' : undefined" @click="open('feed')">选题</button>
			<button class="create" :aria-current="['home', 'direct', 'confirm'].includes(tab) ? 'page' : undefined" @click="open('home')">做节目</button>
			<button class="library" :aria-current="['archive', 'listen'].includes(tab) ? 'page' : undefined" @click="open('archive')">我的节目 · {{ radio.library.length }}</button>
		</nav>
		<button v-if="tab === 'confirm' && !radio.job" @click="back">‹ {{ origin === 'direct' ? '修改话题' : '返回' }}</button>

		<ol v-if="tab !== 'landing' && tab !== 'archive' && tab !== 'feed' && tab !== 'home'" class="steps" aria-label="节目制作步骤">
			<li v-for="(name, index) in ['选题', '制作', '收听']" :key="name" :aria-current="step === index ? 'step' : undefined">
				0{{ index + 1 }}　{{ name }}
			</li>
		</ol>

		<div :key="tab" class="view">
			<RadioLanding v-if="tab === 'landing'" :radio="radio" @open="open" @resume="resumeEpisode" @make="make" @read="readTopic" />
			<section v-if="tab === 'home'" class="home-view">
				<RadioIdeaChat
					:ideas="ideas"
					:ai-name="radio.comment.aiName"
					:voice-name="radio.comment.voiceName"
					:busy="!!radio.job"
					:replying="radio.job === 'Nori 正在听'"
					v-model:format="radio.format"
					v-model:minutes="radio.minutes"
					@confirm="confirmIdea"
				/>

				<div class="routes">
					<button class="route-card" :disabled="!!radio.job" @click="radio.tape.open = true; open('feed')">
						<span class="route-icon">♫</span>
						<div><strong>合辑与来信</strong><small>通勤三条、周末磁带、私人来信与小剧场</small></div>
					</button>
					<button class="route-card" :disabled="!!radio.job" @click="open('direct')">
						<span class="route-icon">✎</span>
						<div>
							<strong>自己点题</strong>
							<small>直接输入主题，自由选频道与时长</small>
						</div>
					</button>
				</div>

				<details class="interests-panel">
					<summary>我的兴趣 · {{ radio.interests.length }}</summary>
					<div class="interest-tags">
						<button
							v-for="word in [...new Set([...sections, ...radio.interests])]"
							:key="word"
							:aria-pressed="radio.interests.includes(word)"
							@click="radio.toggleInterest(word)"
						>
							{{ word }}
						</button>
					</div>
					<form class="interest-form" @submit.prevent="addCustomInterest">
						<input v-model="custom" placeholder="添加自定义兴趣词…" aria-label="自定义兴趣词" maxlength="120" />
						<button>关注</button>
					</form>
				</details>
			</section>

			<RadioFeed
				v-if="tab === 'feed'"
				ref="feedView"
				:citation="citation" :resume-thread="resumeThread"
				@leave-citation="open('listen')"
				:feed="radio.browseFeed()"
				:comment="radio.comment"
				:tape="radio.tape"
				:format="radio.format"
				:minutes="radio.minutes"
				:interests="radio.interests"
				@make="make"
				@restore="(format, minutes) => { radio.format = format; radio.minutes = minutes }"
				@discuss="discuss"
				@article="article"
				@assemble="assemble()"
				@daily="assemble"
				@source="openSource"
				@follow="radio.toggleInterest"
			/>

			<RadioTuneView
				v-if="tab === 'direct' || tab === 'confirm'"
				:mode="tab"
				v-model:title="radio.title"
				v-model:format="radio.format"
				v-model:minutes="radio.minutes"
				:cards="radio.cards"
				:interests="radio.interests"
				:busy="!!radio.job"
				:source="source"
				:ai-name="radio.comment.aiName"
				:voice-name="radio.comment.voiceName"
				:collection="fromTape ? daily ?? radio.tape.draft : undefined"
				:draft-notice="radio.tape.notice"
				@save="radio.tape.save(radio.format, radio.minutes)"
				@choose="choose"
				@discover="radio.discover($event, true)"
				@produce="produce"
				@toggle-interest="radio.toggleInterest"
			/>

			<RadioStudioView
				v-if="tab === 'studio'"
				:title="radio.title"
				:format="radio.format"
				:minutes="radio.minutes"
				:job="radio.job"
				:episode="instructions"
				@open-episode="tab = 'listen'"
			/>

			<RadioPlayerView
				v-if="tab === 'listen' && instructions"
				:radio="radio"
				:episode="instructions"
				@source="openSource"
				@discuss="discuss"
				@locate="locate"
				@resume-produce="radio.produce($event)"
			/>

			<RadioArchiveView
				v-if="tab === 'archive'"
				:library="radio.library"
				:selected-id="instructions?.id"
				:busy="!!radio.job"
				@open="openArchiveEpisode"
				@replay="replayArchiveEpisode"
				@remake="remakeArchiveEpisode"
				@remove="radio.remove"
			/>
		</div>

		<div role="status" aria-live="polite" class="status-bar">
			<p v-if="radio.job" class="status-job">
				<span class="pulse-dot" aria-hidden="true"></span>
				<span>{{ radio.job }}</span>
				<button @click="radio.cancel()">取消</button>
			</p>
			<p v-if="radio.message" class="status-msg">{{ radio.message }}</p>
		</div>
	</main>

	<aside v-if="showMiniPlayer && instructions" class="mini-player" aria-label="迷你播放器">
		<button class="mini-info" @click="tab = 'listen'">
			<span class="mini-dot" :class="{lit: radio.active}"></span>
			<div class="mini-text">
				<strong>{{ instructions.title }}</strong>
				<small>{{ radio.currentChapter ? radio.currentChapter.title : instructions.format }} · {{ clock(instructions.position) }}</small>
			</div>
		</button>
		<button class="mini-toggle" :aria-label="radio.active ? '暂停播放' : '继续播放'" @click="radio.active ? radio.pause() : radio.start()">
			{{ radio.active ? 'Ⅱ' : '▶' }}
		</button>
	</aside>
</section>
</template>

<style scoped src="./radioPage.css"></style>

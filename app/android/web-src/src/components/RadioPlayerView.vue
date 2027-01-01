<script setup lang="ts">
import {computed, ref, type UnwrapNestedRefs} from "vue"
import type {useRadio} from "../composables/useRadio"
import UsageCenter from "./UsageCenter.vue"
import {saveRadioContinuation} from "../services/chat/continuation"
import {citations, readableTape, type Citation} from "../services/radio/materials"
import {clock, duration, formatMeta, isEpisodeReady, type Episode} from "../services/radio/program"

const props = defineProps<{
	radio: UnwrapNestedRefs<ReturnType<typeof useRadio>>
	episode: Episode
}>()

const emit = defineEmits<{
	source: [url: string, rss?: boolean]
	locate: [link: Citation]
	discuss: [text: string]
	resumeProduce: [episode: Episode]
}>()

const showUsage = ref(false)
const ready = computed(() => isEpisodeReady(props.episode))
const saved = computed(() => readableTape(props.episode.tape))
const total = computed(() => duration(props.episode))
const meta = computed(() => formatMeta[props.episode.format])
const dragging = ref<number | null>(null)
const focusCurrent = ref(false)
const shownPosition = computed(() => dragging.value ?? (props.episode.position || 0))
const progressPct = computed(() => total.value > 0 ? Math.min(100, Math.max(0, (shownPosition.value / total.value) * 100)) : 0)

const sleepLabel = computed(() => {
	const mode = props.radio.sleepMode
	if (mode === "off") return "定时: 关"
	if (mode === "chapter") return "播完本章"
	return props.radio.sleepLeft > 0 ? `定时 ${clock(props.radio.sleepLeft)}` : `${mode} 分钟`
})

const rateLabel = computed(() => `${props.radio.rate}x`)
const unfinished = computed(() => props.episode.chapters.filter(part => !part.text).length)
const saving = ref(false)
const reminder = ref<{id: string; index: number; feedback: string}>()
async function leaveChapter(index: number) {
	if (saving.value) return
	const episode = props.episode
	saving.value = true
	reminder.value = {id: episode.id, index, feedback: "正在核对本机稿件…"}
	try {
		const result = await saveRadioContinuation(episode, index)
		reminder.value = {id: episode.id, index, feedback: result.feedback}
	} finally { saving.value = false }
}
function discuss(index: number) {
	const episode = props.episode
	const chapter = episode.chapters[index]
	const time = index === props.radio.chapterIndex ? episode.position : props.radio.chapterStarts[index]
	emit("discuss", ["电台《" + episode.title + "》" + (episode.format === "小小剧场" ? "（虚构）" : ""),
		chapter.title + (ready.value ? " · " + clock(time || 0) : ""), chapter.text.slice(0, 1400)].join("\n"))
}

const onScrubInput = (event: Event) => {
	dragging.value = Number((event.target as HTMLInputElement).value)
}
const onScrubCommit = (event: Event) => {
	const target = Number((event.target as HTMLInputElement).value)
	dragging.value = null
	props.radio.seek(target)
}

const resumeButtonText = computed(() => {
	if (props.episode.chapters.some(chapter => !chapter.text)) return "继续写稿"
	if (props.episode.chapters.some(chapter => chapter.seconds)) return "重试本章并继续配音"
	return "用原稿补配音"
})
</script>

<template>
<section class="player-view" :class="`tone-${meta.tone}`">
	<div class="station">
		<span class="air-badge" :class="{lit: radio.state === 'playing'}">● ON AIR</span>
		<span class="station-freq">FM {{ meta.freq }} · {{ episode.format }}</span>
		<span class="station-state">{{ radio.state === 'playing' ? '播出中' : radio.state === 'buffering' ? '缓冲中' : '待播' }}</span>
	</div>

	<div class="episode-hero">
		<h2>{{ episode.title }}</h2>
		<p class="episode-meta">
			<span>{{ meta.badge }} {{ episode.format }}{{ episode.format === '小小剧场' ? ' · 虚构' : '' }}</span>
			<span>目标 {{ episode.minutes }} 分钟</span>
			<span v-if="ready">实测 {{ clock(total) }}</span>
			<span v-else class="draft-tag">待完成配音</span>
		</p>
		<p v-if="episode.inspiration" class="inspiration-quote">“{{ episode.inspiration }}”</p>
		<details :key="episode.id" @toggle="showUsage = ($event.target as HTMLDetailsElement).open">
			<summary>制作请求与用量</summary>
			<UsageCenter v-if="showUsage" :task="episode.id" />
		</details>
		<details v-if="saved">
			<summary>{{ saved.mode }} · 选材记录</summary>
			<p v-if="saved.note">原始附言 · {{ saved.note }}</p>
			<div v-for="row in saved.segments" :key="row.key">
				<p>{{ row.topic.title }} · {{ row.topic.source }} {{ row.topic.published.slice(0, 10) }}</p>
				<small>选材版本 {{ row.version }} · 制作时保存的原始材料</small>
				<p>{{ row.topic.summary }}</p>
				<p v-for="reply in row.replies" :key="reply.id">回复 #{{ reply.id }} · {{ reply.text }}
					<button @click="emit('locate', {segment:row, id:reply.id, quote:reply.text})">核对原楼</button>
				</p>
				<button v-if="row.topic.url" data-external @click="emit('source', row.topic.url, row.topic.subscription === 'rss')">回到来源 ↗</button>
			</div>
		</details>
		<p v-else-if="episode.tape">选材记录无法核对，请重新选材后再写稿。已保存的稿件和录音仍可查看。</p>
		<button v-if="episode.source?.url" class="source-pill" data-external @click="emit('source', episode.source.url, episode.source.subscription === 'rss')">
			本期来源 · {{ episode.source.source }} · {{ new Date(episode.source.published).toLocaleDateString('zh-CN') }} ↗
		</button>
	</div>

	<div v-if="ready" class="console-card">
		<div v-if="radio.currentChapter" class="now-chapter">
			<span class="now-label">NOW PLAYING · 第 {{ radio.chapterIndex + 1 }}/{{ episode.chapters.length }} 章</span>
			<strong>{{ radio.currentChapter.title }}</strong>
		</div>

		<div class="dial">
			<div class="dial-track" aria-hidden="true">
				<div class="dial-fill" :style="{width: progressPct + '%'}"></div>
			</div>
			<i v-for="(start, idx) in radio.chapterStarts" :key="idx" :style="{left: (total ? start / total * 100 : 0) + '%'}"></i>
			<input
				aria-label="播放进度"
				type="range"
				min="0"
				:max="total || 1"
				step="0.1"
				:disabled="!ready"
				:value="shownPosition"
				@input="onScrubInput"
				@change="onScrubCommit"
			/>
		</div>

		<div class="dial-times">
			<output>{{ clock(shownPosition) }}</output>
			<span>-{{ clock(Math.max(0, total - shownPosition)) }}</span>
		</div>

		<div class="transport">
			<button class="ctrl-btn" aria-label="上一章" :disabled="radio.chapterIndex <= 0 && (episode.position || 0) <= 3" @click="radio.jumpChapter(-1)">⏮</button>
			<button class="ctrl-btn" aria-label="后退15秒" @click="radio.skip(-15)">↶ 15s</button>
			<button class="play-btn" :class="{playing: radio.active}" @click="radio.active ? radio.pause() : radio.start()">
				{{ radio.active ? 'Ⅱ 暂停' : '▶ 播放' }}
			</button>
			<button class="ctrl-btn" aria-label="前进15秒" @click="radio.skip(15)">15s ↷</button>
			<button class="ctrl-btn" aria-label="下一章" :disabled="radio.chapterIndex >= episode.chapters.length - 1" @click="radio.jumpChapter(1)">⏭</button>
		</div>

		<div class="console-tools">
			<button class="tool-pill" :aria-pressed="radio.rate !== 1" @click="radio.cycleRate">语速 {{ rateLabel }}</button>
			<button class="tool-pill" :aria-pressed="radio.sleepMode !== 'off'" @click="radio.cycleSleep">☾ {{ sleepLabel }}</button>
			<button class="tool-pill" :aria-pressed="focusCurrent" @click="focusCurrent = !focusCurrent">{{ focusCurrent ? '只看本章' : '全部逐字稿' }}</button>
		</div>
	</div>

	<div v-else class="incomplete-card">
		<p>这期节目尚未全部录制完成，已有章节和稿件已保存在本机。</p>
		<p>续写约需 {{ unfinished }} 次 {{ radio.comment.aiName }} 请求。补配音会将未录制的章节交给 {{ radio.comment.voiceName }}，语音用量另计。</p>
		<button v-if="episode.chapters[0]?.seconds && !radio.job" @click="radio.previewing ? radio.pause() : radio.preview(episode)">
			{{ radio.previewing ? '停止试听' : '试听首章' }}
		</button>
		<template v-if="!radio.job && (!unfinished || !episode.tape || saved)">
			<button v-if="unfinished" @click="radio.produce(episode, undefined, undefined, false)">补完并配音</button>
			<button class="primary" @click="emit('resumeProduce', episode)">{{ resumeButtonText }}</button>
		</template>
	</div>

	<details class="script-sheet" open>
		<summary>
			<span>章节与逐字稿</span>
			<small>{{ episode.chapters.length }} 章</small>
		</summary>
		<div class="chapter-list">
			<article
				v-for="(chapter, index) in episode.chapters"
				:key="index"
				v-show="!focusCurrent || !ready || index === radio.chapterIndex"
				class="chapter-card"
				:class="{current: ready && index === radio.chapterIndex, done: chapter.seconds > 0}"
			>
				<div class="chapter-head">
					<button class="chapter-jump" :disabled="!ready" @click="radio.seek(radio.chapterStarts[index] ?? 0)">
						<span class="chapter-time">{{ ready ? clock(radio.chapterStarts[index] ?? 0) : `0${index + 1}` }}</span>
						<strong>{{ chapter.title }}</strong>
					</button>
					<span v-if="ready && index === radio.chapterIndex && radio.active" class="live-chip">播出中</span>
					<span v-else-if="chapter.seconds > 0" class="dur-chip">{{ clock(chapter.seconds) }}</span>
					<span v-else class="dur-chip pending">{{ chapter.text ? '待配音' : '待写稿' }}</span>
				</div>
				<p class="chapter-text">{{ chapter.text || '待写稿' }}</p>
				<button v-for="link in citations(chapter.text, saved?.segments ?? [])" :key="link.quote"
					@click="emit('locate', link)">回到原楼 ·「{{ link.quote.slice(0, 30) }}」</button>
				<div v-if="chapter.text" class="chapter-actions">
					<button @click="discuss(index)">聊这一章</button>
					<button :disabled="saving" @click="leaveChapter(index)">留到下次</button>
					<small>接续只留节目名和章号</small>
				</div>
				<p v-if="reminder?.id === episode.id && reminder.index === index" class="chapter-feedback" role="status">
					{{ reminder.feedback }}
				</p>
			</article>
		</div>
	</details>
</section>
</template>

<style scoped>
.player-view { display: flex; flex-direction: column; gap: 14px; }
.station {
	display: flex; align-items: center; gap: 8px;
	font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	letter-spacing: 0.06em; color: var(--px-grey);
	padding: 8px 12px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-ctl);
}
.air-badge.lit { color: var(--px-cyan); }
.station-state { margin-left: auto; color: var(--px-text); }
.episode-hero h2 { margin: 0 0 8px; font-size: 22px; line-height: 1.3; }
.episode-meta {
	display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
	margin: 0 0 8px; font-size: 12px; color: var(--px-grey);
}
.episode-meta span {
	padding: 3px 8px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-pill);
}
.draft-tag { color: var(--px-amber); border-color: var(--px-amber) !important; }
.inspiration-quote {
	margin: 8px 0; padding: 8px 12px; font-size: 13px; line-height: 1.55;
	color: var(--fg-2); border-left: 2px solid var(--px-cyan);
	background: color-mix(in srgb, var(--px-panel) 65%, transparent);
	border-radius: 0 var(--ui-radius-ctl) var(--ui-radius-ctl) 0;
}
.source-pill {
	font: inherit; font-size: 12px; color: var(--px-cyan);
	background: transparent; border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-pill); padding: 6px 12px; cursor: pointer;
}
.console-card {
	padding: 16px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-card);
	box-shadow: var(--ui-shadow);
}
.now-chapter { margin-bottom: 12px; }
.now-label {
	display: block; font: 600 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
	letter-spacing: 0.1em; color: var(--px-cyan); margin-bottom: 4px;
}
.now-chapter strong { font-size: 15px; color: var(--px-text); }
.dial {
	position: relative; padding: 14px 0 4px;
	background: repeating-linear-gradient(90deg, var(--px-line) 0 1px, transparent 1px 4%) top / 100% 10px no-repeat;
}
.dial-track {
	position: absolute; left: 0; right: 0; top: 24px; height: 4px;
	background: var(--px-line); border-radius: 999px; overflow: hidden; pointer-events: none;
}
.dial-fill { height: 100%; background: var(--px-cyan); }
.dial i {
	position: absolute; top: 0; height: 12px;
	border-left: 2px solid var(--px-hilite); pointer-events: none;
}
.dial input { position: relative; width: 100%; margin: 0; accent-color: var(--px-cyan); cursor: pointer; }
.dial-times {
	display: flex; justify-content: space-between;
	font: 600 12px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	color: var(--px-grey); margin: 4px 0 14px;
}
.dial-times output { color: var(--px-cyan); }
.transport {
	display: grid; grid-template-columns: auto auto 1fr auto auto;
	gap: 8px; align-items: center;
}
.ctrl-btn, .play-btn, .tool-pill {
	font: inherit; min-height: 44px; border-radius: var(--ui-radius-ctl);
	cursor: pointer; border: 1px solid var(--ui-line-c);
}
.ctrl-btn {
	background: var(--px-bg); color: var(--px-text); padding: 0 10px; font-size: 13px;
}
.ctrl-btn:disabled { opacity: 0.4; cursor: default; }
.play-btn {
	background: var(--px-cyan); color: var(--px-bg); border-color: var(--px-cyan);
	font-weight: 700; font-size: 15px; padding: 0 16px;
}
.play-btn.playing {
	background: color-mix(in srgb, var(--px-cyan) 18%, var(--px-bg));
	color: var(--px-cyan);
}
.console-tools {
	display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px;
	padding-top: 12px; border-top: 1px solid var(--ui-line-c-soft);
}
.tool-pill {
	flex: 1; min-width: 90px; min-height: 36px; font-size: 12px;
	background: var(--px-bg); color: var(--px-grey); padding: 6px 10px;
}
.tool-pill[aria-pressed="true"] {
	color: var(--px-cyan); border-color: var(--px-cyan);
	background: color-mix(in srgb, var(--px-cyan) 12%, var(--px-bg));
}
.incomplete-card {
	padding: 16px; background: var(--px-panel);
	border: 1px dashed var(--px-amber); border-radius: var(--ui-radius-card);
}
.incomplete-card p { margin: 0 0 12px; font-size: 14px; color: var(--fg-2); }
.script-sheet { border-top: 1px solid var(--ui-line-c-soft); padding-top: 4px; }
.script-sheet summary {
	display: flex; justify-content: space-between; align-items: center;
	padding: 12px 0; cursor: pointer; font-weight: 600;
}
.script-sheet summary small { color: var(--px-grey); font-weight: 400; }
.chapter-list { display: flex; flex-direction: column; gap: 10px; }
.chapter-card {
	padding: 12px 14px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-card);
}
.chapter-card.current {
	border-color: var(--px-cyan);
	background: color-mix(in srgb, var(--px-cyan) 9%, var(--px-panel));
}
.chapter-head { display: flex; align-items: center; gap: 8px; justify-content: space-between; margin-bottom: 8px; }
.chapter-jump {
	display: flex; align-items: center; gap: 8px; flex: 1; text-align: left;
	font: inherit; color: var(--px-text); background: transparent; border: 0;
	padding: 0; min-height: 32px; cursor: pointer;
}
.chapter-jump:disabled { cursor: default; opacity: 0.75; }
.chapter-time {
	font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	color: var(--px-cyan); padding: 3px 6px;
	background: var(--px-bg); border-radius: var(--ui-radius-ctl);
}
.live-chip, .dur-chip {
	font-size: 11px; padding: 2px 8px; border-radius: var(--ui-radius-pill);
	white-space: nowrap;
}
.live-chip { background: var(--px-cyan); color: var(--px-bg); font-weight: 700; }
.dur-chip { color: var(--px-grey); background: var(--px-bg); }
.dur-chip.pending { color: var(--px-amber); }
.chapter-text {
	margin: 0; font-size: 14px; line-height: 1.72;
	color: var(--fg-2); white-space: pre-wrap; overflow-wrap: anywhere;
}
.chapter-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.chapter-actions button {
	background: var(--px-bg); color: var(--px-cyan); border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-pill); min-height: 36px; padding: 6px 12px; font: inherit; font-size: 13px;
}
.chapter-actions button:disabled { opacity: 0.55; }
.chapter-actions small { color: var(--px-grey); font-size: 12px; }
.chapter-feedback { color: var(--fg-2); font-size: 13px; margin: 8px 0 0; }
</style>

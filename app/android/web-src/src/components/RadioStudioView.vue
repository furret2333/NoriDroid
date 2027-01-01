<script setup lang="ts">
import {computed} from "vue"
import {clock, formatMeta, type Episode, type Format, type Minutes} from "../services/radio/program"

const props = defineProps<{
	title: string
	format: Format
	minutes: Minutes
	job: string
	episode?: Episode
}>()

defineEmits<{
	openEpisode: []
}>()

const meta = computed(() => formatMeta[props.format])
const current = computed(() => props.episode && props.episode.title === props.title ? props.episode : undefined)
const totalChapters = computed(() => current.value?.chapters.length || 0)
const writtenCount = computed(() => current.value?.chapters.filter(part => !!part.text).length || 0)
const voicedCount = computed(() => current.value?.chapters.filter(part => part.seconds > 0).length || 0)

const stageIndex = computed(() => {
	if (!totalChapters.value) return 0
	if (writtenCount.value < totalChapters.value) return 1
	if (voicedCount.value < totalChapters.value) return 2
	return 3
})

const progressPct = computed(() => {
	if (!totalChapters.value) return props.job ? 12 : 0
	const totalSteps = totalChapters.value * 2
	const doneSteps = writtenCount.value + voicedCount.value
	return Math.min(100, Math.round((doneSteps / totalSteps) * 100))
})
</script>

<template>
<section class="studio-view">
	<div class="studio-card">
		<div class="studio-top">
			<span class="studio-badge">FM {{ meta.freq }} · {{ format }}</span>
			<span class="studio-pct">{{ progressPct }}%</span>
		</div>
		<h2>{{ title }}</h2>
		<p class="studio-sub">{{ format }} · 目标约 {{ minutes }} 分钟 · {{ meta.tagline }}</p>

		<div class="progress-bar" role="progressbar" :aria-valuenow="progressPct" aria-valuemin="0" aria-valuemax="100">
			<div class="progress-fill" :style="{width: progressPct + '%'}"></div>
		</div>

		<ol class="pipeline" aria-label="演播室制作阶段">
			<li :class="{active: stageIndex === 0, done: stageIndex > 0}"><span>1</span>编排大纲</li>
			<li :class="{active: stageIndex === 1, done: stageIndex > 1}"><span>2</span>逐章写稿<small v-if="totalChapters"> {{ writtenCount }}/{{ totalChapters }}</small></li>
			<li :class="{active: stageIndex === 2, done: stageIndex > 2}"><span>3</span>语音录制<small v-if="totalChapters"> {{ voicedCount }}/{{ totalChapters }}</small></li>
		</ol>
	</div>

	<details v-if="current" class="studio-chapters" open>
		<summary>先看稿件与分章进度（{{ current.chapters.length }} 章）</summary>
		<div class="studio-list">
			<article v-for="(part, idx) in current.chapters" :key="part.title + idx" class="studio-item" :class="{voiced: part.seconds > 0, written: !!part.text && !part.seconds}">
				<div class="studio-item-head">
					<strong>0{{ idx + 1 }} · {{ part.title }}</strong>
					<span class="item-state">
						{{ part.seconds > 0 ? `已录制 ${clock(part.seconds)}` : part.text ? '已写稿' : '待写稿' }}
					</span>
				</div>
				<p>{{ part.text || '正在构思本章画面与开场…' }}</p>
			</article>
		</div>
	</details>

	<button v-if="!job && episode" class="primary open-btn" @click="$emit('openEpisode')">打开节目</button>
</section>
</template>

<style scoped>
.studio-view { display: flex; flex-direction: column; gap: 14px; }
.studio-card {
	padding: 16px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-card);
	box-shadow: var(--ui-shadow);
}
.studio-top {
	display: flex; justify-content: space-between; align-items: center;
	font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	color: var(--px-cyan); margin-bottom: 8px;
}
.studio-card h2 { margin: 0 0 6px; font-size: 20px; }
.studio-sub { margin: 0 0 14px; font-size: 13px; color: var(--px-grey); }
.progress-bar {
	height: 6px; background: var(--px-bg); border-radius: 999px;
	overflow: hidden; margin-bottom: 14px;
}
.progress-fill {
	height: 100%; background: var(--px-cyan);
	transition: width 0.3s ease;
}
.pipeline {
	display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 8px; list-style: none; padding: 0; margin: 0;
}
.pipeline li {
	display: flex; align-items: center; gap: 6px; font-size: 12px;
	color: var(--px-grey); padding: 8px; background: var(--px-bg);
	border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-ctl);
}
.pipeline li span {
	width: 18px; height: 18px; border-radius: 999px;
	display: inline-flex; align-items: center; justify-content: center;
	font-size: 11px; background: var(--px-panel-2); color: var(--px-grey);
}
.pipeline li.active { border-color: var(--px-cyan); color: var(--px-text); }
.pipeline li.active span { background: var(--px-cyan); color: var(--px-bg); font-weight: 700; }
.pipeline li.done { color: var(--px-green); border-color: color-mix(in srgb, var(--px-green) 45%, transparent); }
.pipeline li.done span { background: var(--px-green); color: var(--px-bg); }
.studio-chapters { border-top: 1px solid var(--ui-line-c-soft); }
.studio-chapters summary { padding: 12px 0; cursor: pointer; font-weight: 600; }
.studio-list { display: flex; flex-direction: column; gap: 10px; }
.studio-item {
	padding: 12px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-card);
}
.studio-item.voiced { border-color: color-mix(in srgb, var(--px-green) 55%, transparent); }
.studio-item.written { border-color: color-mix(in srgb, var(--px-cyan) 45%, transparent); }
.studio-item-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.item-state { font-size: 11px; color: var(--px-cyan); }
.studio-item.voiced .item-state { color: var(--px-green); }
.studio-item p { margin: 0; font-size: 13px; line-height: 1.65; color: var(--fg-2); white-space: pre-wrap; }
.open-btn { width: 100%; }
</style>

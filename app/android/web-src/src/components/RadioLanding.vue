<script setup lang="ts">
import {computed, type UnwrapNestedRefs} from "vue"
import type {useRadio} from "../composables/useRadio"
import {clock, episodeProgress, formatMeta, type Episode} from "../services/radio/program"
import {isDiscussion, topicKey, type Topic} from "../services/radio/feed"

const props = defineProps<{radio: UnwrapNestedRefs<ReturnType<typeof useRadio>>}>()
const emit = defineEmits<{
	open: [view: "archive" | "home" | "listen" | "feed"]
	resume: [episode: Episode]
	make: [topic: Topic]
	read: [topic: Topic]
}>()
const picks = computed(() => props.radio.browseFeed().highlights())
const current = computed(() => props.radio.active ? props.radio.selected : props.radio.resume)
function today() {
	const feed = props.radio.browseFeed()
	feed.setLane("discover")
	feed.savePosition()
	emit("open", "feed")
}
</script>
<template>
	<section class="listen-first">
		<button v-if="current" class="resume-card" @click="radio.active ? emit('open', 'listen') : emit('resume', current)">
			<span>{{ radio.active ? '正在播出' : '继续收听' }} · FM {{ formatMeta[current.format].freq }}　{{ clock(current.position) }}</span>
			<strong>{{ current.title }}</strong>
			<span class="progress"><i :style="{width: episodeProgress(current) * 100 + '%'}"></i></span>
		</button>
		<button v-else-if="radio.selected" class="resume-card" @click="emit('open', 'listen')">
			<span>最近打开</span><strong>{{ radio.selected.title }}</strong>
		</button>
		<div class="paths">
			<button @click="today">听听今天有什么<small>浏览近期选题与讨论</small></button>
			<button @click="emit('open', 'home')">想听一个话题<small>{{ radio.ideas.proposal ? '继续上次的灵感' : '一起选题，制作节目' }}</small></button>
			<button @click="emit('open', 'archive')">我的节目<small>本机保存 {{ radio.library.length }} 期</small></button>
		</div>
		<h2>{{ picks[0]?.url ? '今日选题' : '本机选题' }}</h2>
		<button v-for="item in picks" :key="topicKey(item)" class="pick"
			@click="isDiscussion(item) || item.channel === 'hn' ? emit('read', item) : emit('make', item)">
			<small>{{ item.source }} · {{ isDiscussion(item) || item.channel === 'hn' ? '看讨论' : '做节目' }}</small>
			{{ item.title }}
		</button>
		<button class="more" @click="emit('open', 'feed')">更多选题与订阅 ›</button>
	</section>
</template>
<style scoped>
.listen-first { display: grid; gap: 10px; padding-bottom: 24px; }
button { display: grid; gap: 6px; color: var(--fg); text-align: left; line-height: 1.55; font-size: 15px; padding: 12px; min-height: 46px; }
.paths { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,180px),1fr)); gap: 7px; }
.paths button { border: 1px solid var(--line-soft); background: var(--px-panel); border-radius: var(--ui-radius-ctl); }
small { font-size: 13px; color: var(--fg-2); }
.resume-card { border-radius: var(--ui-radius-card); background: linear-gradient(125deg,#164457,#14354c); padding: 20px; }
.resume-card span, .more { color: #91e7d7; font-size: 14px; }
.resume-card strong { font-size: 20px; }
.progress { background: #ffffff24; height: 4px; margin-top: 10px; }
.progress i { background: #91e7d7; height: 100%; display: block; }
h2 { font-size: 16px; margin: 12px 12px 0; color: var(--fg); }
.pick { border-bottom: 1px solid var(--line-soft); overflow-wrap: anywhere; }
.more { justify-content: center; }
</style>

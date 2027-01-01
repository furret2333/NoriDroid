<script setup lang="ts">
import {computed, ref} from "vue"
import {readableTape} from "../services/radio/materials"
import {clock, duration, episodeProgress, formatMeta, formats, isEpisodeReady, type Episode, type Format} from "../services/radio/program"

const props = defineProps<{
	library: Episode[]
	selectedId?: string
	busy: boolean
}>()

defineEmits<{
	open: [episode: Episode]
	replay: [episode: Episode]
	remake: [episode: Episode]
	remove: [episode: Episode]
}>()

const filterFormat = ref<Format | "全部">("全部")
const keyword = ref("")
const formatOptions: Array<Format | "全部"> = ["全部", ...(Object.keys(formats) as Format[])]

const visible = computed(() => {
	const term = keyword.value.trim().toLowerCase()
	return props.library.filter(item => {
		if (filterFormat.value !== "全部" && item.format !== filterFormat.value) return false
		if (!term) return true
		const saved = readableTape(item.tape)
		return [item.title, item.format, item.inspiration || "", item.source?.source || "", saved?.mode,
			...(saved?.segments.map(row => row.topic.title) ?? [])].join(" ").toLowerCase().includes(term)
	})
})

const totalSeconds = computed(() => props.library.reduce((sum, item) => sum + (isEpisodeReady(item) ? duration(item) : 0), 0))
const readyCount = computed(() => props.library.filter(isEpisodeReady).length)
</script>

<template>
<section class="archive-view" aria-label="往期节目档案">
	<div class="archive-mast">
		<div>
			<span class="eyebrow">TAPE ARCHIVE</span>
			<h2>往期节目</h2>
		</div>
		<div v-if="library.length" class="archive-stats">
			<span>{{ library.length }} 期</span>
			<span>· {{ readyCount }} 期可听</span>
			<span v-if="totalSeconds > 0">· {{ clock(totalSeconds) }}</span>
		</div>
	</div>

	<div v-if="library.length" class="archive-filters">
		<div class="filter-pills">
			<button v-for="name in formatOptions" :key="name" type="button" :aria-pressed="filterFormat === name" @click="filterFormat = name">{{ name }}</button>
		</div>
		<input v-if="library.length > 3" v-model="keyword" type="search" aria-label="筛选往期节目" placeholder="筛选标题、栏目或灵感关键词…" maxlength="80" />
	</div>

	<div v-if="!library.length" class="empty-state">
		<p>还没有保存的节目。</p>
		<small>回选题台和 Nori 聊两句，录下第一盘专属磁带吧。</small>
	</div>
	<p v-else-if="!visible.length" class="empty-filter">当前筛选条件下没有匹配的节目。</p>

	<div class="tape-list">
		<article v-for="item in visible" :key="item.id" class="tape-card" :class="[`tone-${formatMeta[item.format].tone}`, {selected: item.id === selectedId}]">
			<div class="tape-head">
				<span class="tape-freq">{{ formatMeta[item.format].badge }} FM {{ formatMeta[item.format].freq }} · {{ item.format }}</span>
				<span class="tape-status" :class="{ready: isEpisodeReady(item)}">
					{{ isEpisodeReady(item) ? clock(duration(item)) : item.chapters.some(p => !p.text) ? (item.chapters[0]?.seconds ? '首章可试听' : '待续稿') : '待补配音' }}
				</span>
			</div>

			<strong class="tape-title">{{ item.title }}</strong>

			<p class="tape-meta">
				目标 {{ item.minutes }} 分钟 · {{ item.chapters.length }} 章
				<span v-if="item.source?.source"> · 来源：{{ item.source.source }}</span>
				<span v-else-if="item.tape"> · {{ item.tape.mode }}</span>
				<span v-else-if="item.inspiration"> · 灵感对话</span>
			</p>

			<div v-if="isEpisodeReady(item) && item.position > 0" class="tape-progress">
				<div class="tape-bar"><span :style="{width: Math.round(episodeProgress(item) * 100) + '%'}"></span></div>
				<small>{{ episodeProgress(item) >= 0.99 ? '已听完' : `已听 ${clock(item.position)}` }}</small>
			</div>

			<div class="tape-actions">
				<button class="primary" @click="$emit('open', item)">打开</button>
				<button v-if="isEpisodeReady(item)" @click="$emit('replay', item)">重播</button>
				<button @click="$emit('remake', item)">同题新版</button>
				<button class="danger" :disabled="busy" @click="$emit('remove', item)">删除</button>
			</div>
		</article>
	</div>
</section>
</template>

<style scoped>
.archive-view { display: flex; flex-direction: column; gap: 12px; }
.archive-mast {
	display: flex; align-items: flex-end; justify-content: space-between;
	gap: 10px; flex-wrap: wrap;
}
.eyebrow {
	display: block; font: 600 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
	letter-spacing: 0.12em; color: var(--px-cyan); margin-bottom: 3px;
}
.archive-mast h2 { margin: 0; font-size: 22px; }
.archive-stats { font-size: 12px; color: var(--px-grey); display: flex; gap: 6px; }
.archive-filters { display: flex; flex-direction: column; gap: 8px; }
.filter-pills { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-pills button {
	font: inherit; font-size: 12px; min-height: 34px; padding: 4px 11px;
	border-radius: var(--ui-radius-pill); background: var(--px-panel);
	border: 1px solid var(--ui-line-c); color: var(--px-grey); cursor: pointer;
}
.filter-pills button[aria-pressed="true"] {
	background: var(--px-cyan); border-color: var(--px-cyan); color: var(--px-bg); font-weight: 600;
}
.archive-filters input {
	font: inherit; width: 100%; box-sizing: border-box; min-height: 40px;
	padding: 8px 12px; color: var(--px-text); background: var(--px-panel);
	border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-ctl);
}
.empty-state, .empty-filter {
	padding: 24px 16px; text-align: center; color: var(--px-grey);
	background: var(--px-panel); border: 1px dashed var(--ui-line-c);
	border-radius: var(--ui-radius-card);
}
.empty-state p { margin: 0 0 6px; color: var(--px-text); }
.tape-list { display: flex; flex-direction: column; gap: 10px; }
.tape-card {
	padding: 14px; background: var(--px-panel);
	border: 1px solid var(--ui-line-c); border-left-width: 3px;
	border-radius: var(--ui-radius-card); box-shadow: var(--ui-shadow);
	display: flex; flex-direction: column; gap: 8px;
}
.tape-card.tone-cyan { border-left-color: var(--px-cyan); }
.tape-card.tone-amber { border-left-color: var(--px-amber); }
.tape-card.tone-green { border-left-color: var(--px-green); }
.tape-card.tone-violet { border-left-color: var(--px-violet); }
.tape-card.selected { border-color: var(--px-cyan); }
.tape-head {
	display: flex; justify-content: space-between; align-items: center; gap: 8px;
	font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.tape-freq { color: var(--px-cyan); }
.tape-status { color: var(--px-amber); }
.tape-status.ready { color: var(--px-grey); }
.tape-title { font-size: 16px; line-height: 1.35; overflow-wrap: anywhere; }
.tape-meta { margin: 0; font-size: 12px; color: var(--px-grey); }
.tape-progress { display: flex; align-items: center; gap: 8px; }
.tape-bar { flex: 1; height: 4px; background: var(--px-bg); border-radius: 999px; overflow: hidden; }
.tape-bar span { display: block; height: 100%; background: var(--px-cyan); }
.tape-progress small { font-size: 11px; color: var(--px-grey); white-space: nowrap; }
.tape-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.tape-actions button {
	font: inherit; font-size: 13px; min-height: 36px; padding: 6px 12px;
	border-radius: var(--ui-radius-ctl); border: 1px solid var(--ui-line-c);
	background: var(--px-bg); color: var(--px-text); cursor: pointer;
}
.tape-actions button.primary {
	background: var(--px-cyan); border-color: var(--px-cyan); color: var(--px-bg); font-weight: 600;
}
.tape-actions button.danger { color: var(--px-red); border-color: color-mix(in srgb, var(--px-red) 45%, transparent); }
.tape-actions button:disabled { opacity: 0.45; cursor: default; }
</style>

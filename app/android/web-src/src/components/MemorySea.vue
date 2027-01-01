<template>
	<section class="memory-sea" aria-label="按主题浏览记忆">
		<label class="sea-search"><span aria-hidden="true">⌕</span>
			<input v-model="query" type="search" class="mem-search-input" aria-label="搜索长期记忆和历史总结" placeholder="搜索长期记忆和历史总结" />
		</label>
		<template v-if="keyword">
			<p role="status" class="sea-caption">长期记忆 {{ hits.length }} 条 · 历史总结 {{ summaryHits.length }} 条</p>
			<p v-if="!hits.length && !summaryHits.length">没有找到「{{ query.trim() }}」</p>
			<button v-for="item in hits.slice(0, limit)" :key="item.id" class="sea-result" @click="show({ kind: 'memory', id: item.id })">
				<small>{{ item.tags?.includes('goal') ? '目标' : '长期记忆' }} · {{ dateLabel(item.createdAt) }}</small>{{ excerpt(item.content) }}
			</button>
			<button v-for="group in summaryHits.slice(0, limit)" :key="group.id" class="sea-result" @click="show({ kind: 'group', id: group.id })">
				<small>历史总结 · {{ dateLabel(group.time) }}</small>{{ excerpt(group.summary) }}
			</button>
			<button v-if="Math.max(hits.length, summaryHits.length) > limit" class="sea-more" @click="limit += 12">更多搜索结果</button>
		</template>
		<template v-else>
			<MemoryGraph v-if="topicStars.length" v-show="!activeTheme" title="主题星图" mode="topics"
				:stars="topicStars" @open="openTheme" />
			<template v-if="activeTheme">
				<button ref="backButton" type="button" class="sea-back" @click="closeTheme">‹ 返回主题星图</button>
				<MemoryGraph :key="activeTheme.id" :title="activeTheme.title" mode="records"
					:stars="detailStars" @open="openDetailStar" />
			</template>
			<p v-if="!topicStars.length" class="sea-empty">数据海里还没有记录</p>
			<div class="sea-links">
				<button @click="show({ kind: 'pinned' })">已固定 <b>{{ pinned.length }}</b></button>
				<button @click="$emit('goals')">陪着你的事 <b>{{ goalCount }}</b></button>
				<button @click="show({ kind: 'unblocked' })">未归组 <b>{{ ungrouped.length }}</b></button>
			</div>
		</template>
		<dialog ref="dialog" class="sea-detail" aria-labelledby="sea-detail-title" @close="selection = null" @click.self="closeBackdrop">
			<div class="sea-detail-head"><strong id="sea-detail-title">{{ detailTitle }}</strong>
				<div class="sea-detail-actions">
					<button v-if="radioSeed" type="button" class="sea-radio-btn" @click="sendToRadio">做成电台</button>
					<button type="button" autofocus @click="dialog?.close()">关闭</button>
				</div>
			</div>
			<template v-if="selectedGroup">
				<small>{{ dateLabel(selectedGroup.time) }}</small>
				<h4 v-if="selectedGroup.summary">历史总结</h4>
				<p v-if="selectedGroup.summary" class="sea-summary">{{ selectedGroup.summary }}</p>
				<h4>长期记忆（{{ detailItems.length }}）</h4>
			</template>
			<template v-for="item in detailItems" :key="item.id">
				<slot name="entry" :item="item" />
			</template>
			<p v-if="!detailItems.length" class="sea-caption">{{ selectedGroup ? '这段对话没有生效的长期记忆。' : '这里暂时没有记忆。' }}</p>
		</dialog>
	</section>
</template>

<script setup lang="ts">
import {computed, nextTick, ref, watch} from "vue"
import type {MemoryBlockView, MemoryItem, MemorySummary} from "../services/memory"
import MemoryGraph, {type MapStar} from "./MemoryGraph.vue"
import {buildMemoryGroups, buildMemoryThemes} from "./memorySeaView"

const props = defineProps<{blocks: MemoryBlockView[]; summaries: MemorySummary[]; memories: MemoryItem[]; unblocked: MemoryItem[]}>()
const emit = defineEmits<{goals: []; radio: [payload: {title: string; summary: string}]}>()
defineSlots<{entry(props: {item: MemoryItem}): unknown}>()
const FRESH_WINDOW_MS = 72 * 60 * 60 * 1000
const isFresh = (time: number) => time > 0 && Date.now() - time < FRESH_WINDOW_MS
const groups = computed(() => buildMemoryGroups(props.blocks, props.summaries, props.memories))
type Selection = {kind: "group" | "memory"; id: string} | {kind: "pinned" | "unblocked"}
const ungrouped = computed(() => props.unblocked.filter(item => !item.tags?.includes("goal")))
const themes = computed(() => buildMemoryThemes(groups.value, ungrouped.value))
const themeId = ref("")
const activeTheme = computed(() => themes.value.find(theme => theme.id === themeId.value))
const backButton = ref<HTMLButtonElement>()
let openedFrom: HTMLElement | undefined
const topicStars = computed<MapStar[]>(() => themes.value.map(theme => ({
	id: theme.id, title: theme.title, label: "主题，" + theme.title, kind: "topic", fresh: isFresh(theme.time),
})))
const detailRecords = computed(() => {
	const theme = activeTheme.value
	if (!theme) return []
	const summariesByMember = new Map<string, string[]>()
	const summaryStars = theme.groups.filter(group => group.summary).map(group => {
		const id = "summary/" + group.id
		for (const item of group.items) {
			const links = summariesByMember.get(item.id) ?? []
			links.push(id)
			summariesByMember.set(item.id, links)
		}
		return {star: {id, kind: "summary" as const,
			title: theme.groups.length > 1 ? "总结 · " + dateLabel(group.time) : "历史总结",
			label: "历史总结，" + dateLabel(group.time), fresh: isFresh(group.time)},
		selection: {kind: "group" as const, id: group.id}}
	})
	const items = new Map([...theme.groups.flatMap(group => group.items), ...theme.items].map(item => [item.id, item]))
	return [...summaryStars, ...[...items.values()].map(item => ({
		star: {id: "memory/" + item.id, kind: "memory" as const, title: item.content, label: "长期记忆，" + item.content,
			fresh: isFresh(item.createdAt), relatedSummaries: summariesByMember.get(item.id)},
		selection: {kind: "memory" as const, id: item.id},
	}))]
})
const detailStars = computed(() => detailRecords.value.map(record => record.star))
const openTheme = (id: string) => {
	openedFrom = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
	themeId.value = id
	void nextTick(() => backButton.value?.focus())
}
const closeTheme = () => {
	themeId.value = ""
	void nextTick(() => openedFrom?.focus())
}
const openDetailStar = (id: string) => {
	const record = detailRecords.value.find(entry => entry.star.id === id)
	if (record) show(record.selection)
}
const limit = ref(12)
const query = ref("")
const keyword = computed(() => query.value.trim().toLowerCase())
watch(keyword, () => { limit.value = 12 })
const hits = computed(() => props.memories.filter(item => item.content.toLowerCase().includes(keyword.value)))
const pinned = computed(() => props.memories.filter(item => item.tags?.includes("pinned")))
const goalCount = computed(() => props.memories.filter(item => item.tags?.includes("goal")).length)
const summaryHits = computed(() => groups.value.filter(group => group.summary.toLowerCase().includes(keyword.value)))
const dateLabel = (time: number) => time ? new Date(time).toLocaleDateString() : "日期未知"
const excerpt = (content: string) => {
	const position = content.toLowerCase().indexOf(keyword.value)
	const start = Math.max(0, position - 16)
	const end = position + keyword.value.length + 32
	return (start ? "…" : "") + content.slice(start, end) + (end < content.length ? "…" : "")
}

const dialog = ref<HTMLDialogElement>()
const selection = ref<Selection | null>(null)
const selectedGroup = computed(() => {
	const selected = selection.value
	return selected?.kind === "group" ? groups.value.find(group => group.id === selected.id) : undefined
})
const detailItems = computed(() => {
	const selected = selection.value
	switch (selected?.kind) {
		case "group": return selectedGroup.value?.items ?? []
		case "memory": return props.memories.filter(item => item.id === selected.id)
		case "pinned": return pinned.value
		case "unblocked": return ungrouped.value
		default: return []
	}
})
const detailTitle = computed(() => {
	switch (selection.value?.kind) {
		case "group": return selectedGroup.value?.title || "对话回顾"
		case "pinned": return "已固定"
		case "unblocked": return "未归组"
		default: return "记忆详情"
	}
})
const radioSeed = computed(() => {
	if (selectedGroup.value) {
		const summary = selectedGroup.value.summary || detailItems.value.map(item => item.content).join("；")
		return summary ? {title: selectedGroup.value.title, summary: summary.slice(0, 560)} : null
	}
	if (selection.value?.kind === "memory" && detailItems.value[0]) {
		const content = detailItems.value[0].content.trim()
		return content ? {title: content.slice(0, 32), summary: content.slice(0, 560)} : null
	}
	return null
})
const sendToRadio = () => {
	if (!radioSeed.value) return
	const payload = radioSeed.value
	dialog.value?.close()
	emit("radio", payload)
}
const show = (selected: Selection) => {
	selection.value = selected
	dialog.value?.showModal()
	if (dialog.value) dialog.value.scrollTop = 0
}
const closeBackdrop = (event: MouseEvent) => {
	const rect = dialog.value?.getBoundingClientRect()
	if (rect && (event.clientY < rect.top || event.clientY > rect.bottom || event.clientX < rect.left || event.clientX > rect.right)) dialog.value?.close()
}
</script>

<style scoped>
.memory-sea { display: grid; gap: 10px; color: var(--fg); }
.memory-sea button { font: inherit; cursor: pointer; }
.sea-search, .sea-result, .sea-detail { border: 1px solid var(--line-strong); background: var(--px-panel); }
.sea-search { display: flex; align-items: center; gap: 8px; padding: 0 12px; border-radius: 12px; color: var(--accent); position: sticky; top: 0; z-index: 1; }
.sea-search span { font-size: 24px; }
.sea-search input { flex: 1; min-width: 0; height: 42px; background: transparent; color: var(--fg); border: 0; font: inherit; }
.sea-links, .sea-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.sea-links button, .sea-more, .sea-detail-head button, .sea-back {
	min-height: 40px; padding: 4px 12px; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--px-panel-2); color: var(--fg);
}
.sea-links button { flex: 1; font-size: 12px; }
.sea-back { justify-self: start; }
.sea-empty { padding: 36px 0; text-align: center; }
.sea-result { display: grid; text-align: left; gap: 4px; padding: 12px; color: var(--fg); border-radius: 10px; overflow-wrap: anywhere; }
.sea-caption, .sea-result small, .sea-detail small { color: var(--fg-2); font-size: 12px; }
.sea-detail {
	position: fixed; inset: auto 0 0; box-sizing: border-box; width: min(100%, 540px); max-height: 78dvh;
	margin: 0 auto; padding: 0 16px max(20px, env(safe-area-inset-bottom)); color: var(--fg);
	border-radius: 20px 20px 0 0; overflow: auto; overscroll-behavior: contain;
}
.sea-detail::backdrop { background: #091724a8; }
.sea-detail-head { position: sticky; top: 0; padding: 14px 0 10px; background: var(--px-panel); }
.sea-detail-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.sea-radio-btn { border-color: var(--px-cyan) !important; color: var(--px-cyan) !important; }
.sea-detail-head strong, .sea-summary { overflow-wrap: anywhere; }
.sea-detail-head button { flex: none; }
.sea-detail h4 { margin: 15px 0 6px; }
.sea-detail :slotted(.mem-item) { margin-top: 8px; }
.sea-summary { white-space: pre-wrap; font-size: 14px; line-height: 1.65; }
</style>

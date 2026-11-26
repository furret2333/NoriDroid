import type {MemoryBlockView, MemoryItem, MemorySummary} from "../services/memory"
import {genericSummaryTopic, withoutGenericSummaryLines} from "../services/memory/core"

export interface MemoryGroup {
	id: string
	title: string
	time: number
	summary: string
	items: MemoryItem[]
}

export interface MemoryTheme {
	id: string
	title: string
	time: number
	groups: MemoryGroup[]
	items: MemoryItem[]
}

const summaryTitle = (content: string): string => withoutGenericSummaryLines(content).trim()
	.replace(/^(?:用户|Nori)\s*(?:原话|建议|节选)[：:]\s*/, "").split(/[。！？\n]/, 1)[0]?.trim() ?? ""

export function buildMemoryGroups(blocks: readonly MemoryBlockView[], summaries: readonly MemorySummary[], memories: readonly MemoryItem[]) {
	const active = new Set(memories.filter(item => !item.tags?.includes("goal")).map(item => item.id))
	// Only summaries exposed by listAll have passed the current deletion filters.
	const remaining = new Map(summaries.map(summary => [summary.id, summary]))
	const groups: MemoryGroup[] = []
	for (const {block, items} of blocks) {
		const summaryId = block.id.replace(/^blk-/, "sum-")
		const summary = remaining.get(summaryId)
		if (summary) remaining.delete(summaryId)
		const members = items.filter(item => active.has(item.id))
		if (!members.length && !summary) continue
		const topic = block.topic.trim()
		groups.push({
			id: block.id, title: (topic && !genericSummaryTopic(topic) ? topic : summaryTitle(summary?.content ?? "") || members[0]?.content) || "对话回顾",
			time: block.msgCount ? block.toTs || block.fromTs : 0,
			summary: summary?.content ?? "", items: members,
		})
	}
	for (const summary of remaining.values()) {
		const title = summaryTitle(summary.content)
		groups.push({
			id: summary.id, title: title || "历史总结", time: summary.toTs || summary.fromTs || 0,
			summary: summary.content, items: [],
		})
	}
	return groups.sort((left, right) => right.time - left.time)
}

/** Group repeated titles across all records without creating a second memory store. */
export const buildMemoryThemes = (groups: readonly MemoryGroup[], ungrouped: readonly MemoryItem[]): MemoryTheme[] => {
	const themes = new Map<string, MemoryTheme>()
	const themeFor = (title: string, time: number): MemoryTheme => {
		const id = title.normalize("NFKC").trim().toLowerCase()
		const theme = themes.get(id) ?? {id, title, time, groups: [], items: []}
		theme.time = Math.max(theme.time, time)
		themes.set(id, theme)
		return theme
	}
	for (const group of groups) themeFor(group.title, group.time).groups.push(group)
	for (const item of ungrouped) themeFor(item.content, item.createdAt).items.push(item)
	return [...themes.values()].sort((a, b) => b.time - a.time)
}

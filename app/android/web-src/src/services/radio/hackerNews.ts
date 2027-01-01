import {FeedError, readFeed} from "./feedTransport"
import type {Topic} from "./feed"

interface NewsItem {
	id: string
	type: "story" | "comment"
	title?: string
	parent?: string
	text: string
	published: string
	children: string[]
	article?: string
	replyCount?: number
}

const isId = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,14}$/.test(value)
export function externalArticle(value: unknown): URL | undefined {
	if (typeof value !== "string" || value.length > 2048 || !/^https:\/\/[a-z\d.-]+[a-z]{2,}(?:\/[^\s\\]*)?$/i.test(value)) return
	try {
		const url = new URL(value)
		if (/\.(?:local|lan|localhost|internal|test|invalid)$/.test(url.hostname) || !url.hostname.includes(".")) return
		if (!url.port && !url.username && !url.password) return url
	} catch { return }
}

export async function newsItem(id: string, signal: AbortSignal, parent?: string) {
	if (!isId(id)) throw new FeedError("invalid")
	const rows = await readFeed("hnItem", id, signal)
	if (!rows.length) return
	const row = rows[0] as NewsItem
	if (rows.length !== 1 || row?.id !== id || !Array.isArray(row.children) || !row.children.every(isId)
		|| typeof row.text !== "string" || typeof row.published !== "string" || !Number.isFinite(Date.parse(row.published))) throw new FeedError("invalid")
	if (parent ? row.type !== "comment" || row.parent !== parent : row.type !== "story" || !row.title?.trim()) throw new FeedError("invalid")
	return {...row, children: [...new Set(row.children)].filter(child => child !== id).slice(0, 40)}
}

// Each batch has a small concurrency cap even when other radio feeds are active.
export async function newsBatch(ids: string[], signal: AbortSignal, parent?: string) {
	const entries: NewsItem[] = []
	let missed = 0
	for (let i = 0; i < ids.length; i += 2) {
		signal.throwIfAborted()
		const pair = await Promise.allSettled(ids.slice(i, i + 2).map(id => newsItem(id, signal, parent)))
		signal.throwIfAborted()
		for (const result of pair) {
			if (result.status === "fulfilled" && result.value) entries.push(result.value)
			else if (result.status === "rejected" && result.reason instanceof FeedError && result.reason.code === "limited") throw result.reason
			else missed++
		}
	}
	return {entries, missed}
}

export async function newsHeadlines(signal: AbortSignal): Promise<Topic[]> {
	const ids = await readFeed("hn", "", signal)
	if (!ids.every(isId)) throw new FeedError("invalid")
	const {entries, missed} = await newsBatch([...new Set(ids)].slice(0, 8), signal)
	if (missed && !entries.length) throw new FeedError("unavailable")
	return entries.map(row => ({
		title: row.title!, id: row.id, summary: row.text, published: row.published,
		source: "Hacker News", category: "英文社区", replyCount: row.replyCount,
		url: "https://news.ycombinator.com/item?id=" + row.id,
	}))
}

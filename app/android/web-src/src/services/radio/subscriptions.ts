import {mergeTopics, type Topic} from "./feed"
import {readFeed, FeedError} from "./feedTransport"
import {externalArticle} from "./hackerNews"

export interface Subscription {
	name: string
	url: string
	show?: string
	group?: string
	minutes?: number
	paused?: boolean
}
export interface Show {id: string; name: string; artist: string}
export const maxSubscriptions = 100
export const frequencies = [15, 30, 60, 180, 360, 720, 1440]
export function schedule(entry: Pick<Subscription, "group" | "minutes" | "paused">) {
	return {
		group: typeof entry.group === "string" ? entry.group.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 24) : "",
		minutes: entry.minutes && frequencies.includes(entry.minutes) ? entry.minutes : 30,
		paused: entry.paused === true,
	}
}
const showId = (id: unknown): id is string => typeof id === "string" && /^[1-9]\d{0,14}$/.test(id)
export function rssHubUrl(route: string, instance: string) {
	const base = publicUrl(instance.trim())
	if (!base || new URL(base).search || !/^rsshub:\/\//i.test(route)) return ""
	const path = route.slice("rsshub://".length).replace(/^\/+/, "")
	if (!path) return ""
	const prefix = base.replace(/\/+$/, "") + "/"
	const url = publicUrl(prefix + path)
	return url.startsWith(prefix) ? url : ""
}
export function publicUrl(raw: string) {
	const url = externalArticle(raw)
	if (!url || raw.includes("#") || /\.(arpa|onion)$/.test(url.hostname)) return ""
	for (const key of url.searchParams.keys()) {
		if (/token|secret|pass|auth|key|signature|credential|session|cookie|^sig$/i.test(key)) return ""
	}
	return url.href.length <= 2048 ? url.href : ""
}
export function normalize(entry: Subscription): Subscription | undefined {
	if (!entry || typeof entry.name !== "string" || typeof entry.url !== "string") return
	const name = entry.name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 120)
	const url = publicUrl(entry.url)
	if (showId(entry.show)) return {...schedule(entry), name: name || "Apple 播客", url, show: entry.show}
	if (url) return {...schedule(entry), name: name || new URL(url).hostname, url}
}
export const subKey = (entry: Subscription) => entry.show ? "apple:" + entry.show : entry.url
export function additions(old: Subscription[], incoming: Subscription[]) {
	const seen = new Set(old.flatMap(row => [subKey(row), row.url]).filter(Boolean))
	const result: Subscription[] = []
	for (const raw of incoming) {
		if (old.length + result.length >= maxSubscriptions) break
		const row = normalize(raw)
		if (!row || seen.has(subKey(row)) || row.url && seen.has(row.url)) continue
		seen.add(subKey(row))
		if (row.url) seen.add(row.url)
		result.push(row)
	}
	return result
}
export function parseOpml(text: string, old: Subscription[]) {
	if (text.length > 1_000_000 || /<!DOCTYPE|<!ENTITY/i.test(text)) throw Error("请选择不含外部声明的 OPML 文件（最多 100 万字符）")
	const doc = new DOMParser().parseFromString(text, "application/xml")
	if (doc.documentElement.localName !== "opml" || doc.querySelector("parsererror")) throw Error("无法读取 OPML 文件")
	const entries: Subscription[] = []
	for (const node of doc.querySelectorAll("opml > body outline")) {
		const url = node.getAttribute("xmlUrl") || node.getAttribute("xmlurl") || ""
		const show = node.getAttribute("noriShow") || undefined
		if (url || show) entries.push({
			name: node.getAttribute("title") || node.getAttribute("text") || "", url, show,
			group: node.getAttribute("category") || node.parentElement?.closest("outline")?.getAttribute("text") || "",
			minutes: Number(node.getAttribute("noriMinutes")), paused: node.getAttribute("noriPaused") === "true",
		})
	}
	const rows = additions(old, entries)
	return {rows, skipped: entries.length - rows.length}
}
export function toOpml(list: Subscription[]) {
	const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
	const rows = list.map(row => {
		const link = row.url ? 'type="rss" xmlUrl="' + escape(row.url) + '"' : 'type="link" url="https://podcasts.apple.com/cn/podcast/id' + row.show + '"'
		const show = row.show ? ' noriShow="' + row.show + '"' : ""
		const group = row.group ? ' category="' + escape(row.group) + '"' : ""
		const options = ' noriMinutes="' + (row.minutes || 30) + '" noriPaused="' + !!row.paused + '"'
		return '<outline text="' + escape(row.name) + '" ' + link + show + group + options + '/>'
	})
	return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>Nori 电台</title></head><body>\n' +
		rows.join("\n") + "\n</body></opml>"
}
export async function shows(term: string, signal: AbortSignal) {
	const query = term.trim()
	const rows = await readFeed(query ? "shows" : "charts", query, signal)
	return rows.filter((row): row is Show => {
		const item = row as Show
		return showId(item?.id) && typeof item.name === "string" && !!item.name && typeof item.artist === "string"
	}).slice(0, 25)
}
export async function readSubscription(input: Subscription, signal: AbortSignal) {
	const row = normalize(input)
	if (!row) throw Error("请输入公开 HTTPS 地址，不能包含凭据、密钥或片段")
	const raw = await readFeed(row.show ? "episodes" : "subscription", row.show || row.url, signal)
	const items = mergeTopics(raw.map(value => {
		const item = value as Topic
		const {title, source, summary, category, published, url} = item || {}
		const base = {title, source, summary, category, published, url}
		return row.show ? {...base, subscription: "podcast", id: item?.id} : {...base, subscription: "rss"}
	}), 12)
	if (!items.length) throw new FeedError("invalid")
	const xml = row.show ? publicUrl((raw[0] as {feedUrl?: string})?.feedUrl || "") : ""
	return {entry: {...row, name: items[0].source || row.name, url: xml || row.url}, items}
}

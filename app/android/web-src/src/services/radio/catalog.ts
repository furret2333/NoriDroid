import {mergeTopics, topicKey, validTopic, type FeedChannel, type Topic} from "./feed"

export const channelNames = {
	tech: "Apple · 科技",
	music: "Apple · 音乐",
	godot: "Godot",
	v2ex: "V2EX · 最新",
	sspai: "少数派",
	hot: "V2EX · 热议",
	gcores: "机核",
	douban: "豆瓣影评",
	ifanr: "爱范儿",
	solidot: "Solidot",
	hn: "Hacker News · 英文",
	ithome: "IT之家",
	appinn: "小众软件",
	bangumi: "Bangumi · 新番日历",
	godotNews: "Godot 博客 · 英文",
	life: "中新网 · 生活",
	nasa: "NASA · 英文",
} satisfies Record<FeedChannel, string>
export const channels = Object.keys(channelNames) as FeedChannel[]
export const choiceChannels: FeedChannel[] = ["hot", "gcores", "douban", "ifanr", "solidot", "hn", "ithome", "appinn", "bangumi", "godotNews", "life", "nasa"]
export type Lane = "discover" | "following" | "tracking" | "saved"
export type SourceState = {
	items: Topic[]
	checked: number
	updated: number
	retryAt: number
	failure: string
	empty: boolean
}
export type Catalog = Record<FeedChannel, SourceState>
export const blankCatalog = (): Catalog => {
	const empty = (): SourceState => ({items: [], checked: 0, updated: 0, retryAt: 0, failure: "", empty: false})
	return Object.fromEntries(channels.map(key => [key, empty()])) as Catalog
}
const CACHE = "radio.feed.v2"
const timestamp = (value: unknown, max: number) =>
	typeof value === "number" && value > 0 && value <= max ? value : 0

export function loadCatalog() {
	const catalog = blankCatalog()
	const raw = localStorage.getItem(CACHE)
	if (raw) {
		const data = JSON.parse(raw)
		const now = Date.now()
		for (const key of channels) {
			const entry = data?.[key]
			if (!Array.isArray(entry?.items)) continue
			const slot = catalog[key]
			slot.items = mergeTopics(entry.items.filter((item: unknown) => validTopic(item) && item.channel === key))
			if (slot.items.length || (entry.empty === true && !entry.items.length)) {
				slot.checked = timestamp(entry.checked, now)
			}
			slot.updated = slot.items.length ? timestamp(entry.updated, slot.checked) : 0
			slot.retryAt = timestamp(entry.retryAt, now + 86400000 * 7)
			slot.empty = entry.empty === true
			slot.failure = typeof entry.failure === "string" ? entry.failure.slice(0, 60) : ""
		}
	} else {
		// V1 只有一个更新时间。保留有效素材，但让每个栏目独立重新核对。
		const old = JSON.parse(localStorage.getItem("radio.feed.v1") || "{}")
		for (const item of mergeTopics(Array.isArray(old?.items) ? old.items : [])) {
			const host = new URL(item.url).hostname
			if (!["github.com", "podcasts.apple.com", "itunes.apple.com"].includes(host)) continue
			const channel = host === "github.com" ? "godot" : item.category === "音乐与声音" ? "music" : "tech"
			catalog[channel].items.push({...item, channel})
		}
	}
	return catalog
}

export function saveCatalog(catalog: Catalog) {
	localStorage.setItem(CACHE, JSON.stringify(catalog))
}

// 有其他来源时，连续两条同源之后先展示下一条不同来源的内容。
export function mixTopics(items: Topic[]) {
	const pending = items.slice()
	const result: Topic[] = []
	const source = (item?: Topic) => item?.subscription ? item.source : item?.channel === "tech" || item?.channel === "music" ? "apple" : item?.channel === "hot" ? "v2ex" : item?.channel
	while (pending.length) {
		const last = source(result[result.length - 1])
		const vary = result.length >= 2 && last === source(result[result.length - 2])
		const index = vary ? pending.findIndex(entry => source(entry) !== last) : 0
		result.push(...pending.splice(Math.max(0, index), 1))
	}
	return result
}

export interface ReadingPosition {key: string; offset: number; index: number; count: number}
export type ListPositions = Partial<Record<Lane, ReadingPosition>>
export function loadBrowseState() {
	const state = {lane: "discover" as Lane, chronological: false, positions: {} as ListPositions}
	try {
		const raw = JSON.parse(localStorage.getItem("radio.browse.v1") || "{}")
		for (const lane of ["discover", "following", "tracking", "saved"] as const) {
			if (raw.lane === lane) state.lane = lane
			const pos = raw.positions?.[lane]
			if (typeof pos?.key === "string" && Number.isFinite(pos.offset) &&
				Number.isInteger(pos.index) && Number.isInteger(pos.count)) state.positions[lane] = pos
		}
		state.chronological = raw.chronological === true
	} catch { /* 无可用位置时从列表顶部开始。 */ }
	return state
}
export function saveBrowseState(state: ReturnType<typeof loadBrowseState>) {
	localStorage.setItem("radio.browse.v1", JSON.stringify(state))
}

export function sameOrder(items: Topic[], previous: Topic[]) {
	return items.length === previous.length && items.every((item, i) =>
		topicKey(item) === topicKey(previous[i]) && item.published === previous[i].published &&
		item.subscription === previous[i].subscription && item.channel === previous[i].channel && item.category === previous[i].category &&
		item.source === previous[i].source && item.url === previous[i].url &&
		item.title === previous[i].title && item.summary === previous[i].summary && item.replyCount === previous[i].replyCount)
}

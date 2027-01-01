import {choiceChannels, mixTopics} from "./catalog"
import {topicKey, type Topic, type FeedChannel} from "./feed"

const key = "radio.preferences.v1"
export const tastes = ["海洋与天气", "声音与城市", "新奇发明", "游戏世界"]
const clues = [/海|潮|雨|风|天空|天气|星空/, /声音|播客|音乐|城|车|街|录音/, /发明|设备|机械|设计|科技|硬件/, /游戏|机核|主机|Godot/i]
export type PreferenceList = "muted" | "less" | "seen" | "follow"
export interface Taste {
	extra: FeedChannel[]
	muted: string[]
	less: string[]
	seen: string[]
	follow: string[]
	hideRead: boolean
	taste: number
}
export function readTaste(): Taste {
	const fresh: Taste = {extra: [], muted: [], less: [], seen: [], follow: [], hideRead: false, taste: 0}
	try {
		const raw = JSON.parse(localStorage.getItem(key) || "{}")
		if (Array.isArray(raw?.extra)) fresh.extra = choiceChannels.filter(item => raw.extra.includes(item))
		for (const name of ["muted", "less", "seen", "follow"] as const) {
			if (Array.isArray(raw?.[name])) fresh[name] = raw[name].filter((v: unknown) => typeof v === "string" && v.length <= 4200).slice(-600)
		}
		if (Number.isInteger(raw?.taste) && tastes[raw.taste]) fresh.taste = raw.taste
		fresh.hideRead = raw?.hideRead === true
	} catch { /* 旧版或者存储暂不可读，保留默认来源。 */ }
	return fresh
}
export const saveTaste = (taste: Taste) => localStorage.setItem(key, JSON.stringify(taste))
export const followed = (item: Topic, taste: Taste, interests: string[]) =>
	!!item.subscription || taste.follow.includes(item.source) || interests.some(value => [item.title, item.summary, item.category, item.source]
		.some(text => text.toLowerCase().includes(value.toLowerCase())))

export function recommendation(items: Topic[], taste: Taste, interests: string[], onlyFollowed: boolean, chronological: boolean) {
	const seen = new Set(taste.hideRead ? taste.seen : [])
	const allowed = items.filter(item => !taste.muted.includes(item.source) && !seen.has(topicKey(item)))
	const chosen = allowed.filter(item => followed(item, taste, interests))
	if (onlyFollowed) return chronological ? chosen : mixTopics(chosen)
	if (chronological) return allowed
	const discovery = allowed.filter(item => !chosen.includes(item))
	const weight = (item: Topic) => Number(taste.less.includes(item.category))
	const byTaste = (a: Topic, b: Topic) => weight(a) - weight(b)
	if (allowed.length <= 12) return mixTopics(allowed.sort(byTaste))
	chosen.sort(byTaste)
	discovery.sort(byTaste)
	// 每十二张留出两张探索位，栏目有限时用另一组补足。
	const merged: Topic[] = []
	while (chosen.length || discovery.length) merged.push(...chosen.splice(0, 10), ...discovery.splice(0, 2))
	return mixTopics(merged)
}
export function noriPick(items: Topic[], taste: number) {
	const pattern = clues[taste]
	const topic = items.find(item => item.url && pattern?.test(item.title + item.summary))
	if (!topic) return
	const detail = (topic.summary.split(/[。！？]/).find(line => pattern.test(line)) || topic.title).trim().slice(0, 60)
	return {topic, detail}
}

// 从已接收的一版内容中挑选，避免正在预览的选材随网络回包跳动。
export function dailyPicks(list: Topic[], taste: Taste, interests: string[], now: number) {
	const seen = new Set(taste.seen)
	const age = (item: Topic) => (now - Date.parse(item.published)) / 86400000
	const score = (item: Topic) => age(item) + Number(seen.has(topicKey(item))) * 8 +
		Number(taste.less.includes(item.category)) * 4 - Number(followed(item, taste, interests)) * 2
	const candidates = list.filter(item => item.url && age(item) >= 0 && age(item) <= 7 &&
		!taste.muted.includes(item.source) && !(taste.hideRead && seen.has(topicKey(item))))
		.sort((a, b) => score(a) - score(b))
	const picks: Topic[] = []
	for (const diverse of [true, false]) {
		for (const item of candidates) {
			if (picks.some(other => other.title === item.title || diverse && other.source === item.source)) continue
			picks.push(item)
			if (picks.length === 3) return picks
		}
	}
	return picks
}

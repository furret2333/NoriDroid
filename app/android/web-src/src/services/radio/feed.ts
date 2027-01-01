import {FeedError, readFeed, type FeedChannel} from "./feedTransport"
import {externalArticle, newsHeadlines} from "./hackerNews"

export {FeedError, type FeedChannel}

export interface Topic {
	title: string
	summary: string
	source: string
	category: string
	published: string
	url: string
	// 已保存的旧节目和 radio.feed.v1 没有这些字段。
	id?: string
	channel?: FeedChannel
	subscription?: "rss" | "podcast"
	replyCount?: number
	authorId?: string
}

export interface FeedReply {
	id: string
	topicId: string
	text: string
	published: string
	floor?: number
	authorId?: string
	byAuthor?: boolean
}

export const evergreenTopics: Topic[] = [
	["游戏里的雨为什么听起来不一样？", "从屋檐、脚步和远雷，听一段游戏里的天气。", "游戏与虚拟世界"],
	["末班车里的城市声景", "关门提示、车轮与报站声，组成一段回家的路。", "城市与旅行"],
	["一首歌的前奏，怎样让你认出它？", "从节奏和音色，聊聊记住旋律之前的几秒钟。", "音乐与声音"],
].map(([title, summary, category]) => ({title, summary, category, source: "常青选题", published: "", url: ""}))

const isDecimalId = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,14}$/.test(value)
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value))
const isText = (value: unknown, max: number): value is string => typeof value === "string" && !!value.trim() && value.length <= max
const hasControl = (text: string) => /[\u0000-\u001f\u007f-\u009f]/.test(text)

// 原文允许范围与请求目标独立。只允许阅读页，不把接口地址当作原文。
function article(url: string) {
	if (typeof url !== "string" || url.length > 4096 || !/^https:\/\/[a-z0-9.-]+\/[^\s\\]*$/i.test(url) || hasControl(url)) return
	try {
		const link = new URL(url)
		if (link.username || link.password || link.port) return
		const {hostname, pathname} = link
		if (hostname === "podcasts.apple.com" || hostname === "itunes.apple.com") {
			const id = link.searchParams.get("i")
			if (id !== null && !isDecimalId(id)) return
			return {site: "apple", id: id ?? undefined}
		}
		if (hostname === "www.ithome.com" && /^\/[0-9/]+\.htm$/.test(pathname)) return {site: "ithome"}
		if (hostname === "www.appinn.com" && /^\/[-a-zA-Z0-9_%]+\/$/.test(pathname)) return {site: "appinn"}
		if (hostname === "www.chinanews.com.cn" && /^\/[a-z]+\/[0-9/-]+\.shtml$/.test(pathname)) return {site: "life"}
		if (hostname === "godotengine.org" && /^\/article\/[-a-zA-Z0-9_]+\/$/.test(pathname)) return {site: "godotNews"}
		if (/^(www|science)\.nasa\.gov$/.test(hostname) && /^\/[-a-zA-Z0-9_/]+\/$/.test(pathname)) return {site: "nasa"}
		if (hostname === "bgm.tv" && /^\/subject\/[1-9]\d{0,14}$/.test(pathname)) return {site: "bangumi", id: pathname.slice(9)}
		if (hostname === "github.com" && /^\/godotengine\/godot\/releases(?:\/tag\/[a-zA-Z0-9_.+-]{1,128})?\/?$/.test(pathname)) return {site: "godot"}
		if (hostname === "sspai.com" && /^\/post\/[1-9]\d{0,14}\/?$/.test(pathname)) return {site: "sspai"}
		if (/^(?:www\.)?gcores\.com$/.test(hostname) && /^\/(?:articles|radios|videos)\/[1-9]\d{0,14}\/?$/.test(pathname)) return {site: "gcores"}
		if (/^(?:www|movie)\.douban\.com$/.test(hostname) && /^\/review\/[1-9]\d{0,14}\/?$/.test(pathname)) return {site: "douban"}
		if (/^(?:www\.)?ifanr\.com$/.test(hostname) && /^\/(?:app\/|minapp\/|article\/)?[1-9]\d{0,14}\/?$/.test(pathname)) return {site: "ifanr"}
		if (/^(?:www\.)?solidot\.org$/.test(hostname) && pathname === "/story" && /^\?sid=[1-9]\d{0,14}$/.test(link.search)) return {site: "solidot"}
		if (hostname === "news.ycombinator.com" && pathname === "/item" && /^\?id=[1-9]\d{0,14}$/.test(link.search)) return {site: "hn", id: link.search.slice(4)}
		const thread = /^\/t\/([1-9]\d{0,14})\/?$/.exec(pathname)
		if (hostname === "www.v2ex.com" && thread) return {site: "v2ex", id: thread[1]}
	} catch { return }
}

export const isFeedLink = (url: string) => !!article(url)

const siteOf: Record<FeedChannel, string> = {
	tech: "apple", music: "apple", godot: "godot", sspai: "sspai", v2ex: "v2ex", hot: "v2ex",
	gcores: "gcores", douban: "douban", ifanr: "ifanr", solidot: "solidot", hn: "hn",
	ithome: "ithome", appinn: "appinn", life: "life", godotNews: "godotNews", nasa: "nasa", bangumi: "bangumi",
}
export const isDiscussion = (item: Topic) => item.channel === "v2ex" || item.channel === "hot" ||
	(!item.subscription && item.channel === undefined && article(item.url)?.site === "v2ex")

export function validTopic(item: unknown): item is Topic {
	if (!item || typeof item !== "object") return false
	const entry = item as Topic
	const link = entry.subscription === "rss" && externalArticle(entry.url) ? {site: "rss", id: undefined} : article(entry.url)
	if (entry.subscription !== undefined) {
		if (entry.channel !== undefined || entry.replyCount !== undefined) return false
		if (entry.subscription === "rss") {
			if (link?.site !== "rss" || entry.id !== undefined) return false
		} else if (entry.subscription !== "podcast" || link?.site !== "apple" || !link.id || entry.id !== link.id) return false
	}
	if (!link || !isDate(entry.published) || !isText(entry.title, 500) || !isText(entry.category, 200)) return false
	if (typeof entry.source !== "string" || entry.source.length > 200 || typeof entry.summary !== "string" || entry.summary.length > 8000) return false
	if (entry.channel !== undefined && (typeof entry.channel !== "string" || siteOf[entry.channel] !== link.site)) return false
	if (entry.id !== undefined && (!isText(entry.id, 200) || hasControl(entry.id) || (link.id && link.id !== entry.id))) return false
	if (entry.replyCount !== undefined && (!Number.isSafeInteger(entry.replyCount) || entry.replyCount < 0)) return false
	return link.site !== "v2ex" || (entry.id === link.id && entry.source === "V2EX")
}

export function topicKey(topic: Topic): string {
	if (!topic.url) return "local:" + topic.title
	if (topic.subscription === "rss") return "rss:" + topic.url
	if (topic.channel && topic.id) return siteOf[topic.channel] + ":" + topic.id
	const link = article(topic.url)
	return (link?.site || "url") + ":" + (topic.id || link?.id || topic.url)
}

// 旧缓存缺少 ID 时也按原文去重，新数据优先；只向节目和本机缓存传递已登记字段。
function fields(item: Topic): Topic {
	const {title, summary, source, category, published, url, id, channel, replyCount} = item
	const topic: Topic = {title, summary, source, category, published, url}
	if (id !== undefined) topic.id = id
	if (channel !== undefined) topic.channel = channel
	if (item.subscription) topic.subscription = item.subscription
	if (replyCount !== undefined) topic.replyCount = replyCount
	return topic
}

export function mergeTopics(items: Topic[], limit = 60): Topic[] {
	const unique: Topic[] = []
	const keys = new Set<string>(), urls = new Set<string>()
	if (!Array.isArray(items)) return unique
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i]
		if (!validTopic(item)) continue
		const key = topicKey(item)
		if (keys.has(key) || urls.has(item.url)) continue
		keys.add(key)
		urls.add(item.url)
		unique.push(fields(item))
	}
	return unique.reverse().sort((left, right) => Date.parse(right.published) - Date.parse(left.published)).slice(0, limit)
}

async function topics(op: FeedChannel | "search" | "topic", arg: string, signal: AbortSignal): Promise<Topic[]> {
	const rows = op === "hn" ? await newsHeadlines(signal) : await readFeed(op, arg, signal)
	if (op === "topic" && rows.length > 1) throw new FeedError("invalid")
	const channel = op === "topic" ? "v2ex" : op === "search" ? undefined : op
	const items: Topic[] = []
	for (const row of rows) {
		if (!row || typeof row !== "object") continue
		const topic = {...row, channel}
		if (!validTopic(topic) || topic.subscription) continue
		if (op === "search" && article(topic.url)?.site !== "apple") continue
		if (op === "topic" && topic.id !== arg) continue
		const item = fields(topic)
		if (op === "topic" && isDecimalId(topic.authorId)) item.authorId = topic.authorId
		items.push(item)
	}
	if (rows.length && !items.length) throw new FeedError("invalid")
	return items
}

export function fetchReleases(page: number, signal: AbortSignal) {
	if (!Number.isInteger(page) || page < 2 || page > 10) throw new FeedError("invalid")
	return topics("godot", String(page), signal)
}

export async function fetchChannel(channel: FeedChannel, signal: AbortSignal): Promise<Topic[]> {
	try { return await topics(channel, "", signal) }
	catch (error) {
		if (channel !== "godot" || !window.NoriFeed || !(error instanceof FeedError) || error.code !== "limited") throw error
		try {
			const rows = await readFeed("godotAtom", "", signal)
			const items = mergeTopics(rows.map(row => ({...row as Topic, channel: "godot"})))
			if (items.length) return items
		} catch { /* 保留 GitHub API 限流期限 */ }
		throw error
	}
}

export async function searchPodcasts(term: string, signal: AbortSignal): Promise<Topic[]> {
	const query = term.trim()
	if (!query || query.length > 100 || hasControl(query)) throw new FeedError("invalid")
	return topics("search", query, signal)
}

async function threadTopic(id: string, signal: AbortSignal) {
	const items = await topics("topic", id, signal)
	if (!items.length) throw new FeedError("unavailable")
	return items[0]
}

async function threadReplies(id: string, signal: AbortSignal) {
	const rows = await readFeed("replies", id, signal)
	if (rows.length > 500) throw new FeedError("invalid")
	const replies = new Map<string, FeedReply>()
	const deleted = new Set<string>()
	for (const row of rows) {
		const reply = row as FeedReply & {deleted?: boolean}
		if (!isDecimalId(reply?.id) || reply.topicId !== id) throw new FeedError("invalid")
		if (reply.deleted === true) {
			deleted.add(reply.id)
			replies.delete(reply.id)
			continue
		}
		if (deleted.has(reply.id)) continue
		if (!isDate(reply.published) || !isText(reply.text, 1600)) throw new FeedError("invalid")
		const item: FeedReply = {id: reply.id, topicId: id, text: reply.text, published: reply.published}
		if (isDecimalId(reply.authorId)) item.authorId = reply.authorId
		if (reply.floor !== undefined && Number.isSafeInteger(reply.floor) && reply.floor > 0) item.floor = reply.floor
		replies.set(item.id, item)
	}
	return {replies: [...replies.values()], deleted: [...deleted]}
}

export async function fetchThread(id: string, signal: AbortSignal): Promise<{topic: Topic; replies: FeedReply[]; deleted?: string[]}> {
	if (!isDecimalId(id)) throw new FeedError("invalid")
	if (signal.aborted) throw new DOMException("已取消读取", "AbortError")
	const pair = new AbortController()
	const cancel = () => pair.abort()
	signal.addEventListener("abort", cancel, {once: true})
	try {
		const [topic, {replies, deleted}] = await Promise.all([threadTopic(id, pair.signal), threadReplies(id, pair.signal)])
		for (const reply of replies) {
			if (topic.authorId && reply.authorId === topic.authorId) reply.byAuthor = true
			delete reply.authorId
		}
		delete topic.authorId
		return deleted.length ? {topic, replies, deleted} : {topic, replies}
	} finally {
		signal.removeEventListener("abort", cancel)
		cancel()
	}
}

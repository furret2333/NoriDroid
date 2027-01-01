// All sources are opt-in. The host chooses only those whose terms allow this use.
const numeric = value => /^[1-9]\d{0,14}$/.test(String(value))
const text = (value, limit) => typeof value === "string" ? value.slice(0, limit * 4)
	.replace(/<\/?[a-z][^<>]*>/gi, " ").replace(/\s+/gu, " ").trim().slice(0, limit) : ""
const date = value => {
	const time = typeof value === "number" ? value * 1000 : Date.parse(value)
	return Number.isFinite(time) ? new Date(time).toISOString() : ""
}
const threadUrl = id => "https://www.v2ex.com/t/" + id
const v2ex = row => ({
	id: String(row.id), source: "V2EX", channel: "v2ex", category: text(row.node?.title, 80) || "讨论",
	title: text(row.title, 180), summary: text(row.content, 8000), published: date(row.created), url: threadUrl(row.id),
	replyCount: Number.isSafeInteger(row.replies) && row.replies >= 0 ? row.replies : undefined,
})
const sources = {
	v2ex: {host: "www.v2ex.com", path: "/api/topics/latest.json"},
	tech: {host: "itunes.apple.com", path: "/search?term=%E7%A7%91%E6%8A%80&country=cn&entity=podcastEpisode&limit=12"},
	music: {host: "itunes.apple.com", path: "/search?term=%E9%9F%B3%E4%B9%90&country=cn&entity=podcastEpisode&limit=12"},
	godot: {host: "api.github.com", path: "/repos/godotengine/godot/releases?per_page=6"},
}
export const registered = Object.keys(sources)
const poster = (row, key) => {
	if (!row || row.deleted || row.draft || row.prerelease) return
	if (key === "v2ex") return {...v2ex(row), summary: text(row.content, 420)}
	if (key === "godot") {
		if (!/^https:\/\/github\.com\/godotengine\/godot\/releases\/tag\/[a-zA-Z0-9_.+-]+$/.test(row.html_url)) return
		return {id: String(row.id), channel: key, source: "Godot 官方公告", title: text(row.name || row.tag_name, 180),
			category: "游戏与虚拟世界", summary: text(row.body, 420), url: row.html_url, published: date(row.published_at)}
	}
	if (typeof row.trackViewUrl !== "string" || !/^https:\/\/(podcasts|itunes)\.apple\.com\/[^\s\\]+$/.test(row.trackViewUrl)) return
	return {id: String(row.trackId), channel: key, source: text(row.collectionName, 80) || "Apple 播客",
		title: text(row.trackName, 180), category: key === "tech" ? "科技与好奇" : "音乐与声音",
		summary: text(row.description || row.shortDescription, 420), published: date(row.releaseDate), url: row.trackViewUrl}
}

export class SourceError extends Error {
	constructor(code, retry = 0) { super(code); this.retry = retry }
}
export function publicSources({request = fetch, now = Date.now} = {}) {
	const cache = new Map(), pending = new Map(), blocked = new Map()
	async function load(host, path, convert) {
		const url = "https://" + host + path
		const seen = cache.get(url)
		if (seen && seen.until > now()) return seen
		if (pending.has(url)) return pending.get(url)
		const operation = (async () => {
			try {
				const remaining = (blocked.get(host) || 0) - now()
				if (remaining > 0) throw new SourceError("limited", Math.ceil(remaining / 1000))
				if (pending.size >= 8) throw new SourceError("busy", 5)
				const response = await request(url, {
					signal: AbortSignal.timeout(10000), headers: {"User-Agent": "NoriDroid public directory"},
					credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
				})
				if (!response.ok) {
					await response.body?.cancel()
					const raw = response.headers.get("retry-after")
					if (response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") ||
						(raw && [403, 503].includes(response.status))) {
						const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw || "") - now()) / 1000)
						const reset = Number(response.headers.get("x-ratelimit-reset")) - Math.floor(now() / 1000)
						const retry = Math.min(86400, seconds > 0 ? seconds : reset > 0 ? reset : 60)
						blocked.set(host, now() + retry * 1000)
						throw new SourceError("limited", retry)
					}
					throw new SourceError([401,403,404,410,451].includes(response.status) ? "denied" : "unavailable")
				}
				const buffers = []
				let bytes = 0
				for await (const part of response.body) {
					bytes += part.length
					if (bytes > 3 * 1048576) throw new SourceError("invalid")
					buffers.push(part)
				}
				const data = convert(JSON.parse(Buffer.concat(buffers).toString("utf8")))
				const policy = response.headers.get("cache-control") || ""
				const ttl = Number(/(?:^|,)\s*max-age=(\d+)/i.exec(policy)?.[1] || 180)
				const result = {data, updated: now(), until: now() + Math.min(ttl, 900) * 1000,
					stale: false, fallback: !/must-revalidate|no-cache/i.test(policy)}
				if (!/no-store|private|no-cache/i.test(policy) && ttl > 0) {
					if (cache.size >= 128) cache.delete(cache.keys().next().value)
					cache.set(url, result)
				} else cache.delete(url)
				return result
			} catch (error) {
				const failure = error instanceof SourceError ? error : new SourceError("unavailable")
				if (failure.message === "denied") cache.delete(url)
				else if (seen?.fallback && now() - seen.updated < 86400000) {
					return {...seen, stale: true, error: failure.message, retryAfter: failure.retry || undefined}
				}
				throw failure
			}
		})()
		pending.set(url, operation)
		try { return await operation } finally { pending.delete(url) }
	}

	async function channel(key) {
		if (!registered.includes(key)) throw new SourceError("denied")
		const {host, path} = sources[key]
		const result = await load(host, path, body => {
			const rows = host === "itunes.apple.com" ? body.results : body
			if (!Array.isArray(rows)) throw new SourceError("invalid")
			const cards = rows.slice(0, 60).map(row => poster(row, key)).filter(row => row && numeric(row.id) && row.title && row.published)
			return [...new Map(cards.map(row => [row.id, row])).values()]
		})
		return {items: result.data, updated: result.updated, stale: result.stale, error: result.error, retryAfter: result.retryAfter}
	}

	async function thread(id) {
		if (!numeric(id)) throw new SourceError("denied")
		const {host} = sources.v2ex
		const topic = await load(host, "/api/topics/show.json?id=" + id, rows => {
			if (!Array.isArray(rows) || rows.length !== 1 || String(rows[0]?.id) !== id || rows[0].deleted) throw new SourceError("denied")
			const entry = v2ex(rows[0])
			if (!entry.title || !entry.published) throw new SourceError("invalid")
			return entry
		})
		if (topic.stale) throw new SourceError(topic.error, topic.retryAfter)
		const replies = await load(host, "/api/replies/show.json?topic_id=" + id, rows => {
			if (!Array.isArray(rows)) throw new SourceError("invalid")
			const items = rows.filter(row => row && !row.deleted && String(row.topic_id) === id && numeric(row.id))
				.map(row => ({id: String(row.id), topicId: id, text: text(row.content, 1600), published: date(row.created)}))
				.filter(row => row.text && row.published)
			return [...new Map(items.map(row => [row.id, row])).values()]
		})
		if (replies.stale) throw new SourceError(replies.error, replies.retryAfter)
		return {topic: topic.data, items: replies.data, updated: Math.min(topic.updated, replies.updated), stale: false}
	}
	return {channel, thread}
}

export type FeedChannel = "tech" | "music" | "godot" | "v2ex" | "sspai" | "hot" | "gcores" | "douban" | "ifanr" | "solidot" | "hn"
	| "ithome" | "appinn" | "life" | "godotNews" | "nasa" | "bangumi"
export type FeedOperation = FeedChannel | "search" | "topic" | "replies" | "hnItem"
	| "shows" | "episodes" | "charts" | "subscription" | "godotAtom" | "article"

const messages = {
	gone: "来源已明确移除此内容",
	missing: "本次未找到内容，无法确认是否已删除",
	limited: "来源限流，请稍后重试",
	offline: "无法连接来源，请检查网络",
	timeout: "读取来源超时",
	invalid: "来源返回的内容无法核对",
	unavailable: "来源暂不可用",
	denied: "来源不允许读取，请前往原站查看",
}
type FeedCode = keyof typeof messages

export class FeedError extends Error {
	readonly code: FeedCode
	readonly retryAfter?: number

	constructor(code: FeedCode, retryAfter?: number) {
		super(messages[code])
		this.name = "FeedError"
		this.code = code
		if (typeof retryAfter === "number" && Number.isSafeInteger(retryAfter) && retryAfter >= 0) this.retryAfter = Math.min(retryAfter, 86400)
	}
}

interface FeedBridge {
	request(requestId: string, op: FeedOperation, arg: string): void
	cancel(requestId: string): void
}

declare global {
	interface Window {
		NoriFeed?: FeedBridge
		__noriFeedResult?: (json: string) => void
	}
}

type Row = Record<string, unknown>
let serial = 0
const pending = new Map<string, (result: Row) => void>()
const receive = (raw: string) => {
	let result: Row
	try { result = JSON.parse(raw) } catch { return }
	// 无法识别请求的回包不能让其他来源失败。对应请求仍受独立超时保护。
	if (typeof result?.requestId === "string") pending.get(result.requestId)?.(result)
}

function nativeRequest(bridge: FeedBridge, op: FeedOperation, arg: string, signal: AbortSignal): Promise<unknown[]> {
	return new Promise((resolve, reject) => {
		const id = `feed-${Date.now()}-${++serial}`
		const detach = () => {
			pending.delete(id)
			signal.removeEventListener("abort", cancel)
			if (!pending.size && window.__noriFeedResult === receive) delete window.__noriFeedResult
		}
		const cancel = () => {
			detach()
			try { bridge.cancel(id) } catch { /* 已隔离迟到回包 */ }
			reject(new DOMException("已取消读取", "AbortError"))
		}
		pending.set(id, result => {
			detach()
			if (result.ok === true && Array.isArray(result.items)) return resolve(result.items)
			const code = result.code
			if (result.ok === false && typeof code === "string" && Object.prototype.hasOwnProperty.call(messages, code)) {
				return reject(new FeedError(code as FeedCode, typeof result.retryAfter === "number" ? result.retryAfter : undefined))
			}
			reject(new FeedError("invalid"))
		})
		window.__noriFeedResult = receive
		signal.addEventListener("abort", cancel, {once: true})
		try { bridge.request(id, op, arg) }
		catch { detach(); reject(new FeedError("unavailable")) }
	})
}

const clean = (value: unknown, size: number) => typeof value === "string"
	? value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, size)
	: ""
const webId = (id: unknown) => typeof id === "string" || Number.isSafeInteger(id) ? String(id) : undefined

// 仅为没有原生桥的浏览器保留已有两个目录。原生失败不能自动改走另一条请求路径。
async function browserRequest(op: FeedOperation, arg: string, signal: AbortSignal): Promise<unknown[]> {
	if (op !== "tech" && op !== "music" && op !== "search" && op !== "godot") throw new FeedError("unavailable")
	const term = op === "tech" ? "科技" : op === "music" ? "音乐" : arg
	const url = op === "godot"
		? "https://api.github.com/repos/godotengine/godot/releases?per_page=6" + (arg ? "&page=" + encodeURIComponent(arg) : "")
		: "https://itunes.apple.com/search?" + new URLSearchParams({term, country: "cn", entity: "podcastEpisode", limit: "12"})
	const response = await fetch(url, {signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error"})
	const {status, headers} = response
	const after = headers.get("Retry-After")
	if (status === 429 || (status === 403 && (headers.get("X-RateLimit-Remaining") === "0" || after)) || (status === 503 && after)) {
		const seconds = after && /^\d+$/.test(after) ? Number(after) : Math.ceil((Date.parse(after || "") - Date.now()) / 1000)
		const reset = Number(headers.get("X-RateLimit-Reset")) - Math.floor(Date.now() / 1000)
		throw new FeedError("limited", seconds > 0 ? seconds : reset > 0 ? reset : 60)
	}
	if (status === 401 || status === 403 || status === 451) throw new FeedError("denied")
	if (status === 410) throw new FeedError("gone")
	if (status === 404) throw new FeedError("missing")
	if (status === 408 || status === 504) throw new FeedError("timeout")
	if (!response.ok) throw new FeedError("unavailable")
	const data = await response.json()
	const rows = op === "godot" ? data : data?.results
	if (!Array.isArray(rows)) throw new FeedError("invalid")
	if (op === "godot") return rows.filter(row => !row?.draft && !row?.prerelease).map(row => {
		const name = clean(row?.name || row?.tag_name, 120)
		return {
			id: webId(row?.id), title: name && "Godot · " + name, summary: clean(row?.body, 420),
			source: "Godot 官方公告", category: "游戏与虚拟世界", published: row?.published_at, url: row?.html_url,
		}
	})
	const category = op === "tech" ? "科技与好奇" : op === "music" ? "音乐与声音" : "播客检索"
	return rows.map(row => ({
		id: webId(row?.trackId), title: clean(row?.trackName, 180), summary: clean(row?.description || row?.shortDescription, 420),
		source: clean(row?.collectionName, 80) || "Apple 播客", category, published: row?.releaseDate, url: row?.trackViewUrl,
	}))
}

export async function readFeed(op: FeedOperation, arg: string, signal: AbortSignal): Promise<unknown[]> {
	if (signal.aborted) throw new DOMException("已取消读取", "AbortError")
	const controller = new AbortController()
	const abort = () => controller.abort()
	const timer = setTimeout(abort, 15000)
	signal.addEventListener("abort", abort, {once: true})
	try {
		const bridge = window.NoriFeed
		const rows = await (bridge
			? nativeRequest(bridge, op, arg, controller.signal)
			: browserRequest(op, arg, controller.signal))
		if (controller.signal.aborted) throw new FeedError("timeout")
		return rows
	} catch (error) {
		if (signal.aborted) throw new DOMException("已取消读取", "AbortError")
		if (controller.signal.aborted) throw new FeedError("timeout")
		if (error instanceof FeedError) throw error
		throw new FeedError(error instanceof SyntaxError ? "invalid" : "offline")
	} finally {
		clearTimeout(timer)
		signal.removeEventListener("abort", abort)
	}
}

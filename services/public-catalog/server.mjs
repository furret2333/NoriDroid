import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {readFile, stat} from "node:fs/promises"
import {createServer} from "node:http"
import {join, resolve} from "node:path"
import {pipeline} from "node:stream/promises"
import {pathToFileURL} from "node:url"
import {publicSources, registered, SourceError} from "./sources.mjs"

const tag = input => '"' + createHash("sha256").update(input).digest("hex") + '"'
export function page(items, start, count) {
	return {items: items.slice(start, start + count), next: start + count < items.length ? String(start + count) : null}
}
function paging(url, names) {
	for (const key of url.searchParams.keys()) {
		if (!names.includes(key) || url.searchParams.getAll(key).length !== 1) throw Error("query")
	}
	const start = url.searchParams.get("cursor") ?? "0"
	const count = url.searchParams.get("count") ?? "12"
	if (!/^\d{1,5}$/.test(start) || !/^[1-9]\d?$/.test(count) || Number(count) > 50) throw Error("page")
	return [Number(start), Number(count)]
}

export function createDirectory(root, enabled = [], feeds = publicSources()) {
	const allowed = [...new Set(enabled)]
	if (!allowed.every(key => registered.includes(key))) throw Error("Unknown public source")
	return createServer(async (req, res) => {
		const end = (status, data, headers = {}) => {
			res.writeHead(status, {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff", ...headers})
			res.end(data == null ? undefined : JSON.stringify(data))
		}
		try {
			if (!["GET", "HEAD"].includes(req.method)) return end(405, {error: "read-only"}, {Allow: "GET, HEAD"})
			if (req.headers.authorization || req.headers.cookie || req.headers["transfer-encoding"] ||
				Number(req.headers["content-length"] || 0) > 0) return end(400, {error: "public requests only"})
			if (!req.url.startsWith("/v1/") || req.url.length > 512) return end(404)
			const url = new URL(req.url, "http://localhost")
			if (url.pathname === "/v1/feed") {
				const [start, count] = paging(url, ["source", "channel", "cursor", "count"])
				const selected = url.searchParams.get("source") ?? "all"
				const channel = url.searchParams.get("channel")
				const keys = allowed.filter(key => (selected === "all" || selected === key ||
					(selected === "apple" && ["music","tech"].includes(key))) && (!channel || key === channel))
				if (!keys.length) return end(403, {error: "no permitted source"})
				const results = await Promise.all(keys.map(async key => {
					try { return {key, ...await feeds.channel(key)} }
					catch (error) { return {key, error: error.message, retryAfter: error.retry || undefined, items: [], stale: true} }
				}))
				const items = results.flatMap(result => result.items).sort((a,b) => Date.parse(b.published) - Date.parse(a.published))
				const sources = results.map(({items, ...meta}) => meta)
				const retry = Math.max(...sources.map(source => source.retryAfter || 0))
				const ok = sources.some(source => source.updated)
				return end(ok ? 200 : retry ? 429 : 503, {...page(items, start, count), sources,
					updated: Math.max(...sources.map(source => source.updated || 0)), stale: sources.some(source => source.stale)},
					!ok && retry ? {"Retry-After": String(retry)} : {})
			}
			const thread = /^\/v1\/threads\/v2ex\/([1-9]\d{0,14})$/.exec(url.pathname)
			if (thread) {
				const [start, count] = paging(url, ["cursor","count"])
				const original = "https://www.v2ex.com/t/" + thread[1]
				if (!allowed.includes("v2ex")) return end(403, {error: "denied", original})
				try {
					const {items, ...meta} = await feeds.thread(thread[1])
					return end(200, {...page(items, start, count), ...meta, original})
				} catch (error) {
					const code = error instanceof SourceError ? error.message : "unavailable"
					return end(code === "denied" ? 403 : error.retry ? 429 : 503, {error: code, original},
						error.retry ? {"Retry-After": String(error.retry)} : {})
				}
			}
			if (url.search) return end(400)
			const raw = await readFile(join(root, "catalog.json"))
			if (url.pathname === "/v1/catalog") {
				const headers = {ETag: tag(raw), "Cache-Control":"no-cache"}
				if (req.headers["if-none-match"] === headers.ETag) return end(304, null, headers)
				return end(200, JSON.parse(raw), headers)
			}
			const file = /^\/v1\/files\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,79})\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,79})\/([a-f0-9]{64})$/.exec(url.pathname)
			if (!file) return end(404)
			const [, id, version, digest] = file
			const entry = JSON.parse(raw).items.find(row => row.status === "available" && row.id === id &&
				row.version === version && row.sha256 === digest)
			if (!entry) return end(404)
			const path = join(root, "files", id, version, digest)
			const {size} = await stat(path)
			if (size !== entry.bytes) return end(503)
			const etag = '"' + digest + '"'
			const range = req.headers.range && (!req.headers["if-range"] || req.headers["if-range"] === etag)
			const offsets = range ? /^bytes=(\d+)-(\d*)$/.exec(req.headers.range) : undefined
			const start = Number(offsets?.[1] || 0)
			const last = Math.min(size - 1, Number(offsets?.[2] || (size - 1)))
			if (range && (!offsets || start > last)) return end(416, null, {"Content-Range": "bytes */" + size})
			res.writeHead(range ? 206 : 200, {ETag: etag, "Content-Type": "application/octet-stream", "Accept-Ranges": "bytes",
				"Content-Length": last - start + 1, "Cache-Control": "public, max-age=3600, must-revalidate",
				...(range ? {"Content-Range": "bytes " + start + "-" + last + "/" + size} : {})})
			if (req.method === "HEAD") return res.end()
			await pipeline(createReadStream(path, {start, end: last}), res)
		} catch (error) {
			if (res.headersSent) res.destroy()
			else end(error?.code === "ENOENT" ? 404 : 400, {error: "request unavailable"})
		}
	})
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const enabled = (process.env.PUBLIC_SOURCES || "").split(",").filter(Boolean)
	createDirectory(resolve(process.argv[2] || "./public"), enabled).listen(Number(process.env.PORT || 8080), "127.0.0.1")
}

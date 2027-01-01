import assert from "node:assert/strict"
import {createRequire} from "node:module"
import {mkdtemp, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import path from "node:path"
import {pathToFileURL} from "node:url"

const {build} = createRequire(import.meta.resolve("vite"))("esbuild")
const dir = await mkdtemp(path.join(tmpdir(), "nori-catalog-"))
const globals = ["window", "localStorage", "fetch", "setTimeout", "clearTimeout"]
const original = new Map(globals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
const originalNow = Date.now
const published = "2026-12-23T08:00:00Z"
const tech = {
	id: "103", title: "科技早班车", summary: "未来", source: "科技播客", category: "科技与好奇", published,
	url: "https://podcasts.apple.com/cn/podcast/id1?i=103",
}
const music = {
	...tech, id: "104", title: "音乐散步", source: "声音书房", category: "音乐与声音",
	url: "https://podcasts.apple.com/cn/podcast/id1?i=104",
}
const godot = {
	id: "105", title: "Godot 更新", summary: "", source: "Godot 官方公告", category: "游戏与虚拟世界", published,
	url: "https://github.com/godotengine/godot/releases/tag/4.8-stable",
}
const article = {
	id: "106", title: "数码日记", summary: "", source: "少数派", category: "科技与创作", published,
	url: "https://sspai.com/post/106",
}
const thread = {
	id: "107", title: "想换手机吗？", summary: "换电池", source: "V2EX", category: "问与答", published,
	url: "https://www.v2ex.com/t/107", replyCount: 2,
}

const requests = [], cancelled = [], cache = new Map(), timers = new Map()
let now = Date.parse("2026-12-24T00:00:00Z"), serial = 0, blocked = false
const advance = ms => {
	now += ms
	for (const [id, timer] of timers) {
		if (timer.time > now) continue
		timers.delete(id)
		timer.run()
	}
}
const flush = () => new Promise(resolve => setImmediate(resolve))
const last = op => requests.findLast(request => request.op === op)
const send = (op, data) => {
	const call = typeof op === "string" ? last(op) : op
	window.__noriFeedResult(JSON.stringify({requestId: call.id, ...data}))
}
const ok = (op, ...items) => send(op, {ok: true, items})
const fail = (op, code, retryAfter) => send(op, {ok: false, code, retryAfter})
const slot = (view, key) => view.status.find(s => s.key === key)
const titles = view => view.visible.filter(item => item.url).map(item => item.title)
const snapshot = () => JSON.parse(cache.get("radio.feed.v2"))
const legacy = ({id, ...item}) => item

try {
	const outfile = path.join(dir, "catalog.mjs")
	await build({
		stdin: {resolveDir: path.join(import.meta.dirname, ".."), contents: `
			export {useRadioFeed} from "./src/composables/useRadioFeed"
			export {loadCatalog, mixTopics, sameOrder} from "./src/services/radio/catalog"`},
		outfile, bundle: true, format: "esm", platform: "node",
	})
	const {useRadioFeed, loadCatalog, mixTopics, sameOrder} = await import(pathToFileURL(outfile))
	Date.now = () => now
	globalThis.setTimeout = (run, delay) => {
		timers.set(++serial, {time: now + delay, run})
		return serial
	}
	globalThis.clearTimeout = id => timers.delete(id)
	globalThis.window = {NoriFeed: {
		request(id, op, arg) { requests.push({id, op, arg}) },
		cancel(id) { cancelled.push(id) },
	}}
	globalThis.fetch = () => { throw Error("unexpected network access") }
	Object.defineProperty(globalThis, "localStorage", {configurable: true, value: {
		get length() { return cache.size },
		key: i => [...cache.keys()][i],
		getItem(key) { if (blocked) throw Error("blocked"); return cache.get(key) ?? null },
		setItem(key, value) { if (blocked) throw Error("blocked"); cache.set(key, value) },
	}})
	const create = () => useRadioFeed(() => ["科技与好奇"])
	let view = create()
	assert.equal(requests.length, 0)
	view.enter()
	view.enter()
	assert.deepEqual(requests.map(r => r.op).sort(), ["godot", "music", "sspai", "tech", "v2ex"])
	assert.ok(view.status.every(item => item.loading))
	ok("tech", tech)
	fail("music", "offline")
	ok("godot")
	fail("v2ex", "limited", 37)
	await flush()
	assert.equal(slot(view, "sspai").loading, true)
	assert.deepEqual(titles(view), [tech.title])
	ok("sspai", article)
	await flush()
	const first = now
	assert.equal(slot(view, "tech").updated, first)
	assert.equal(slot(view, "tech").cached, false)
	assert.equal(slot(view, "music").updated, 0)
	assert.match(slot(view, "music").error, /网络/)
	assert.equal(slot(view, "godot").empty, true)
	assert.equal(slot(view, "godot").error, "")
	assert.equal(slot(view, "godot").checked, first)
	assert.equal(slot(view, "v2ex").retryAt, first + 37000)
	assert.equal(snapshot().sspai.items[0].id, article.id)
	assert.equal(snapshot().v2ex.updated, 0)
	view.leave()
	assert.equal(timers.size, 0)
	console.log("PASS cold open starts five independent reads once and separates errors, empty pages and live rows")

	advance(4000)
	view = create()
	view.enter()
	assert.deepEqual(requests.slice(5).map(r => r.op), ["music"])
	assert.equal(slot(view, "tech").cached, true)
	assert.equal(slot(view, "v2ex").retryAt, first + 37000)
	await view.refresh(["v2ex"])
	assert.equal(requests.length, 6)
	ok("music", music)
	await flush()
	assert.equal(view.pending, true)
	assert(!titles(view).includes(music.title))
	view.applyUpdates()
	assert(titles(view).includes(music.title))
	assert.equal(slot(view, "music").cached, false)
	assert.equal(slot(view, "tech").cached, true)
	advance(34000)
	assert.equal(slot(view, "v2ex").retryAt, 0)
	const retry = view.refresh(["v2ex"])
	assert.equal(requests.length, 7)
	ok("v2ex", thread)
	await retry
	assert.equal(view.pending, true)
	view.applyUpdates()
	assert.equal(slot(view, "v2ex").error, "")
	assert(titles(view).includes(thread.title))
	console.log("PASS warm open keeps per-channel freshness, retries only failures and honors persisted Retry-After")

	advance(1000)
	const update = view.refresh(["tech", "music", "sspai"])
	ok("tech")
	fail("music", "timeout")
	ok("sspai", {...article, title: "修订后的标题"})
	await update
	assert.equal(slot(view, "tech").empty, true)
	assert.equal(slot(view, "tech").checked, now)
	assert.equal(slot(view, "tech").updated, first)
	assert.equal(slot(view, "music").updated, first + 4000)
	assert.match(slot(view, "music").error, /超时/)
	assert.equal(slot(view, "music").cached, true)
	assert.equal(snapshot().tech.items[0].id, tech.id)
	assert.equal(snapshot().music.items[0].id, music.id)
	assert.equal(snapshot().sspai.items[0].title, "修订后的标题")
	assert(titles(view).includes(article.title))
	assert.equal(view.pending, true)
	view.applyUpdates()
	assert.equal(view.pending, false)
	assert(titles(view).includes("修订后的标题"))
	assert.deepEqual(mixTopics(["tech", "music", "music", "godot"].map(channel => ({channel}))).map(t => t.channel),
		["tech", "music", "godot", "music"])
	console.log("PASS empty and failed reads preserve old content, changed cards wait for manual acceptance and Apple lanes mix as one source")

	view.filter("仅查询不存档")
	const staleSearch = view.search()
	const stale = last("search")
	view.filter("音乐")
	assert(cancelled.includes(stale.id))
	assert.deepEqual(titles(view), [music.title])
	const liveSearch = view.search()
	ok(stale, tech)
	await staleSearch
	assert.equal(view.searching, true)
	ok("search", {...music, title: "联网命中"})
	await liveSearch
	assert.deepEqual(titles(view), ["联网命中"])
	view.savePosition({key: "apple:104", offset: -7, index: 0, count: 1})
	assert(!JSON.stringify([...cache]).includes("联网命中"))
	assert(!JSON.stringify([...cache]).includes("仅查询不存档"))
	const denied = view.search()
	fail("search", "limited", 12)
	await denied
	const atLimit = requests.length
	await view.search()
	assert.equal(requests.length, atLimit)
	assert.match(view.notice, /限流/)
	assert.deepEqual(titles(view), [music.title])
	advance(13000)
	const none = view.search()
	ok("search")
	await none
	assert.deepEqual(view.visible, [])
	view.setLane("following")
	assert.deepEqual(titles(view), [tech.title])
	assert.equal(view.position(), undefined)
	console.log("PASS search cancellation rejects late results, reuses local filters during throttling and keeps search data out of storage")

	const oldRun = view.refresh(["tech"])
	const oldRequest = last("tech")
	view.leave()
	assert(cancelled.includes(oldRequest.id))
	view.enter()
	const newRun = view.refresh(["tech"])
	ok(oldRequest, {...tech, title: "迟到的旧条目"})
	await oldRun
	assert.equal(slot(view, "tech").loading, true)
	ok("music", music)
	ok("tech", {...tech, title: "重开后刷新"})
	await newRun
	await flush()
	assert.equal(snapshot().tech.items[0].title, "重开后刷新")
	assert.deepEqual(titles(view), [tech.title])
	view.applyUpdates()
	assert.deepEqual(titles(view), ["重开后刷新"])
	const moved = view.refresh(["tech"])
	ok("tech", {...tech, title: "重开后刷新", category: "创作"})
	await moved
	assert.equal(view.pending, true)
	assert.deepEqual(titles(view), ["重开后刷新"])
	view.applyUpdates()
	assert.deepEqual(titles(view), [])
	const originalCard = {...tech, channel: "tech"}
	for (const change of [{source: "新版播客"}, {channel: "music"}, {url: tech.url + "&l=zh"}]) {
		assert.equal(sameOrder([originalCard], [{...originalCard, ...change}]), false)
	}
	view.leave()
	assert.equal(timers.size, 0)
	console.log("PASS leaving cancels refresh and old callbacks cannot overwrite or clear a new in-flight request")

	cache.clear()
	const v1 = JSON.stringify({updated: now, items: [legacy(tech), legacy(music), legacy(godot), {...legacy(tech), url: "http://example.org"}]})
	cache.set("radio.feed.v1", v1)
	const migrated = loadCatalog()
	for (const key of ["tech", "music", "godot"]) {
		assert.equal(migrated[key].items.length, 1)
		assert.equal(migrated[key].items[0].channel, key)
		assert.equal(migrated[key].checked, 0)
	}
	view = create()
	const start = requests.length
	view.enter()
	assert.equal(requests.length, start + 5)
	assert.equal(titles(view).length, 3)
	for (const request of requests.slice(start)) fail(request, "offline")
	await flush()
	assert.equal(cache.get("radio.feed.v1"), v1)
	assert.equal(snapshot().music.items[0].title, music.title)
	assert.equal(slot(view, "tech").cached, true)
	view.leave()
	console.log("PASS v1 cache retains valid rows and original snapshot while forcing source-by-source validation")

	cache.clear()
	const entry = (items, empty = false) => ({items, checked: now, updated: now, empty, failure: "", retryAt: 0})
	cache.set("radio.feed.v2", JSON.stringify({
		tech: entry([{...tech, channel: "tech"}]),
		music: entry([{...music, channel: "tech"}]),
		godot: entry([], true),
		v2ex: entry([{...thread, channel: "v2ex", url: "https://localhost/t/107"}]),
		sspai: entry([{...article, channel: "sspai", url: "https://sspai.com.localhost/post/106"}]),
	}))
	const recovered = loadCatalog()
	for (const key of ["music", "v2ex", "sspai"]) {
		assert.deepEqual(recovered[key].items, [])
		assert.equal(recovered[key].updated, 0)
		assert.equal(recovered[key].checked, 0)
	}
	assert.equal(recovered.tech.checked, now)
	assert.equal(recovered.godot.checked, now)
	view = create()
	const recovery = requests.length
	view.enter()
	assert.deepEqual(titles(view), [tech.title])
	assert.deepEqual(requests.slice(recovery).map(call => call.op).sort(), ["music", "sspai", "v2ex"])
	view.leave()
	await flush()
	console.log("PASS malformed v2 channels and localhost links trigger selective revalidation, preserving valid and empty slots")

	cache.clear()
	view = create()
	view.enter()
	ok("tech", tech)
	await flush()
	view.holdList()
	ok("v2ex", {...thread, published: "2026-12-24T00:00:00Z"})
	for (const key of ["music", "sspai", "godot"]) ok(key)
	await flush()
	assert.deepEqual(titles(view), [tech.title])
	assert(view.pending)
	view.applyUpdates()
	assert.deepEqual(titles(view), [thread.title, tech.title])
	view.leave()
	console.log("PASS a late source on cold start cannot reorder the list once the reader scrolls")

	cache.clear()
	view = create()
	view.enter()
	ok("tech", tech)
	ok("v2ex", thread)
	ok("sspai", article)
	ok("music", music)
	ok("godot", godot)
	await flush()
	const priorCount = requests.length
	view.switchChannel("hot")
	assert.equal(requests.length, priorCount + 1)
	ok("hot", thread)
	await flush()
	view.applyUpdates()
	assert.equal(titles(view).filter(title => title === thread.title).length, 1)
	view.toggle("muted", thread.source)
	assert(!titles(view).includes(thread.title))
	view.readItem(music)
	view.undoPreference()
	assert(titles(view).includes(thread.title))
	view.toggleRead()
	assert(!titles(view).includes(music.title))
	view.toggle("follow", godot.source)
	view.setLane("following")
	assert(titles(view).includes(godot.title))
	view.leave()
	view = create()
	view.enter()
	assert(view.taste.extra.includes("hot"))
	assert.equal(view.taste.hideRead, true)
	assert(view.taste.follow.includes(godot.source))
	view.switchChannel("hot")
	assert(!view.status.some(slot => slot.key === "hot"))
	view.leave()
	console.log("PASS opt-in sources, muting, undo, read filters and followed publishers survive reopening")

	cache.clear()
	view = create()
	view.enter()
	ok("godot", godot)
	for (const key of ["music", "tech", "v2ex", "sspai"]) ok(key)
	await flush()
	const countBefore = requests.length
	const page = view.prefetch()
	await view.prefetch()
	assert.equal(requests.length, countBefore + 1)
	assert.equal(last("godot").arg, "2")
	ok("godot", godot, {...godot, id:"206", title:"上一版", url:godot.url.replace("4.8","4.7")})
	await page
	assert.deepEqual(titles(view), [godot.title, "上一版"])
	const end = view.prefetch()
	ok("godot")
	await end
	assert(!view.canPage)
	view.leave()
	console.log("PASS only release pages are prefetched, deduplicated and stopped at the end")

	cache.clear()
	view = create()
	view.enter()
	for (const op of ["tech","music","v2ex","sspai"]) ok(op)
	fail("godot", "limited", 120)
	await flush()
	ok("godotAtom", godot)
	await flush()
	assert(titles(view).includes(godot.title))
	const sub = {name:"新站", url:"https://news.example.org/feed"}
	const card = {...article, source:"新站", url:"https://news.example.org/a"}
	assert(view.subscriptions.add([sub]))
	assert(!view.subscriptions.add([sub]))
	ok("subscription", card, card)
	await flush()
	view.applyUpdates()
	view.setLane("following")
	assert.deepEqual(titles(view), [card.title])
	assert.equal(view.subscriptions.unread.size, 0)
	view.reading.toggleSaved(view.visible[0])
	view.leave()
	view = create()
	view.enter()
	assert.deepEqual(titles(view), [card.title])
	view.subscriptions.refresh(true)
	fail("subscription", "offline")
	await flush()
	assert(view.subscriptions.rows[0].state.error)
	const previousJob = last("subscription")
	view.subscriptions.refresh()
	assert.equal(last("subscription"), previousJob)
	advance(301000)
	view.subscriptions.refresh()
	assert.notEqual(last("subscription"), previousJob)
	ok("subscription", {...card, title:"今日选材", url:"https://news.example.org/b", published:new Date(now).toISOString()})
	await flush()
	assert(view.pending)
	assert.equal(view.subscriptions.unread.size, 1)
	assert.deepEqual(titles(view), [card.title])
	view.applyUpdates()
	assert.equal(view.daily[0].title, "今日选材")
	assert.deepEqual(titles(view), ["今日选材",card.title])
	view.readItem(view.visible[0])
	assert.equal(view.subscriptions.unread.size, 0)
	view.subscriptions.refresh(true)
	view.subscriptions.remove(sub.url)
	assert(cancelled.includes(last("subscription").id))
	view.applyUpdates()
	assert.equal(titles(view).length, 0)
	view.setLane("saved")
	assert.deepEqual(titles(view), [card.title])
	view.leave()
	console.log("PASS subscription refresh, cache, retry, daily picks, removal, bookmarks and Atom fallback")

	cache.clear()
	view = create()
	view.enter()
	for (const op of ["tech","music","v2ex","sspai","godot"]) ok(op)
	await flush()
	const second = {name:"另一个源", url:"https://another.example.org/rss", paused:true}
	assert(view.subscriptions.add([sub, second]))
	const initial = last("subscription")
	assert.equal(initial.arg, sub.url)
	view.subscriptions.configure(sub.url, {paused:true, group:"生活", minutes:60})
	assert(cancelled.includes(initial.id))
	view.subscriptions.refresh(true)
	assert.equal(last("subscription"), initial)
	view.subscriptions.move(sub.url, 1)
	view.leave()
	view = create()
	view.enter()
	assert.equal(view.subscriptions.rows[1].entry.group, "生活")
	assert.equal(last("subscription"), initial)
	view.subscriptions.configure(sub.url, {paused:false})
	assert.notEqual(last("subscription"), initial)
	ok("subscription", card)
	await flush()
	const current = last("subscription")
	advance(31 * 60000)
	view.subscriptions.refresh()
	assert.equal(last("subscription"), current)
	advance(30 * 60000)
	view.subscriptions.refresh()
	assert.notEqual(last("subscription"), current)
	assert.equal(last("subscription").arg, sub.url)
	view.leave()
	console.log("PASS paused sources cancel pending work and skip refresh, per-source cadence and manual order survive reloading")

	blocked = true
	view = create()
	view.enter()
	assert(view.storageError)
	ok("tech", tech)
	for (const key of ["music", "godot", "v2ex", "sspai"]) ok(key)
	await flush()
	assert.match(view.storageError, /未保存/)
	assert.deepEqual(titles(view), [tech.title])
	view.leave()
	assert.equal(timers.size, 0)
	assert.equal(window.__noriFeedResult, undefined)
	console.log("PASS unavailable localStorage reports unsaved data without losing readable responses or leaking callbacks")
} finally {
	Date.now = originalNow
	for (const [name, descriptor] of original) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor)
		else delete globalThis[name]
	}
	await rm(dir, {recursive: true, force: true})
}

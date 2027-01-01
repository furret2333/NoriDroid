import assert from "node:assert/strict"
import {readdirSync} from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"

const root = path.resolve(import.meta.dirname, "..")
const modules = path.join(root, "node_modules/.pnpm")
const pkg = readdirSync(modules).find(name => name.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(modules, pkg, "node_modules/esbuild/lib/main.js")))
const bundle = await build({
	stdin: {resolveDir: root, contents: `
		export * from "./src/services/radio/feed"
		export * from "./src/services/radio/hackerNews"
		export * from "./src/services/radio/materials"`},
	bundle: true, write: false, format: "esm", platform: "node",
})
const feed = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"))
const {fetchChannel, fetchThread, searchPodcasts, FeedError, isFeedLink, validTopic, topicKey, mergeTopics, evergreenTopics} = feed

const published = "2026-12-23T08:00:00Z"
const apple = {
	id: "1001234567891", title: "雨声", summary: "城市散步", source: "夜间电台", category: "科技与好奇", published,
	url: "https://podcasts.apple.com/cn/podcast/id123?i=1001234567891",
}
const thread = {
	id: "1266857", title: "换手机了吗？", summary: "讨论", source: "V2EX", category: "问与答", published,
	url: "https://www.v2ex.com/t/1266857", replyCount: 2,
}
const article = {
	id: "https://sspai.com/post/12345", title: "风景", summary: "散步", source: "少数派", category: "科技与创作", published,
	url: "https://sspai.com/post/12345",
}
const reply = {id: "18414461", topicId: thread.id, text: "换了", published}
const {signal} = new AbortController()
const errorIs = code => error => error instanceof FeedError && error.code === code
const oldFetch = globalThis.fetch
const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window")

try {
	globalThis.window = {}
	const {id, ...legacy} = apple
	const fresh = {...apple, title: "新标题", channel: "tech"}
	const revised = {...fresh, url: apple.url + "&l=zh", channel: "music"}
	assert.equal(validTopic(legacy), true)
	assert.equal(topicKey(legacy), topicKey(revised))
	assert.deepEqual(mergeTopics([null, legacy, fresh, revised, {...article, extra: "discard"}]), [revised, article])
	assert.equal(mergeTopics([apple, thread, article], 2).length, 2)
	assert.equal(new Set(evergreenTopics.map(topicKey)).size, evergreenTopics.length)
	for (const url of [
		"http://sspai.com/post/123", "https://sspai.com:444/post/123", "https://example.org@www.v2ex.com/t/12",
		"https://www.v2ex.com/api/topics/latest.json", "https://podcasts.apple.com.invalid/a", "https://github.com/other/project",
		"https://api.github.com/repos/godotengine/godot/releases", "https://sspai.com/login", "javascript:void(0)",
	]) assert.equal(isFeedLink(url), false)
	for (const item of [
		{...thread, id: "34"}, {...thread, channel: "tech"}, {...thread, replyCount: -1}, {...apple, published: ""},
		{...thread, id: undefined}, {...article, channel: "search"}, {...apple, channel: "v2ex"}, {...apple, title: "  "},
	]) assert.equal(validTopic(item), false)
	console.log("PASS radio legacy cache, canonical IDs, deduplication, field and source checks")

	const calls = []
	globalThis.fetch = async (url, options) => {
		calls.push({url: new URL(url), options})
		if (url.includes("api.github.com")) {
			const release = {id: 42, name: "4.8", html_url: "https://github.com/godotengine/godot/releases/tag/4.8-stable", published_at: published}
			return Response.json([release, {...release, draft: true}, {...release, prerelease: true}])
		}
		return Response.json({results: [
			{trackId: Number(apple.id), trackName: apple.title, description: "<b>城市散步</b>", collectionName: apple.source, releaseDate: published, trackViewUrl: apple.url},
			{trackName: "不匹配来源", releaseDate: published, trackViewUrl: thread.url}, null,
		]})
	}
	assert.deepEqual(await fetchChannel("tech", signal), [{...apple, channel: "tech"}])
	assert.equal((await fetchChannel("music", signal))[0].category, "音乐与声音")
	assert.equal((await searchPodcasts(" 雨 + 风&雪 ", signal))[0].category, "播客检索")
	assert.equal((await fetchChannel("godot", signal)).length, 1)
	assert.deepEqual(calls.slice(0, 3).map(call => call.url.searchParams.get("term")), ["科技", "音乐", "雨 + 风&雪"])
	assert.equal(calls[3].url.href, "https://api.github.com/repos/godotengine/godot/releases?per_page=6")
	assert.ok(calls.every(({options}) => options.credentials === "omit" && options.referrerPolicy === "no-referrer" && options.redirect === "error"))
	await assert.rejects(fetchChannel("v2ex", signal), errorIs("unavailable"))
	await assert.rejects(fetchChannel("sspai", signal), errorIs("unavailable"))
	assert.equal(calls.length, 4)
	globalThis.fetch = async () => new Response("", {status: 429, headers: {"Retry-After": "43"}})
	await assert.rejects(searchPodcasts("雨", signal), error => errorIs("limited")(error) && error.retryAfter === 43)
	globalThis.fetch = async () => new Response("not JSON")
	await assert.rejects(fetchChannel("godot", signal), errorIs("invalid"))
	console.log("PASS browser fallback keeps Apple and Godot, rejects unregistered directories and classifies errors")

	let webRequests = 0
	globalThis.fetch = async () => { webRequests++; throw Error("unexpected fetch") }
	const requests = [], cancelled = []
	window.NoriFeed = {
		request(requestId, op, arg) { requests.push({requestId, op, arg}) },
		cancel(requestId) { cancelled.push(requestId) },
	}
	const respond = (call, result) => window.__noriFeedResult(JSON.stringify({requestId: call.requestId, ...result}))
	const ok = (call, items) => respond(call, {ok: true, items})
	const listing = fetchChannel("v2ex", signal)
	const rss = fetchChannel("sspai", signal)
	const search = searchPodcasts("窗外", signal)
	assert.deepEqual(requests.map(({op, arg}) => [op, arg]), [["v2ex", ""], ["sspai", ""], ["search", "窗外"]])
	assert.equal(new Set(requests.map(row => row.requestId)).size, 3)
	window.__noriFeedResult("bad response")
	ok({requestId: "unknown"}, [])
	ok(requests[1], [article])
	ok(requests[1], [])
	ok(requests[2], [apple])
	ok(requests[0], [thread, article])
	assert.deepEqual(await listing, [{...thread, channel: "v2ex"}])
	assert.deepEqual(await rss, [{...article, channel: "sspai"}])
	assert.deepEqual(await search, [apple])
	assert.equal(window.__noriFeedResult, undefined)
	console.log("PASS independent bridge requests survive unknown, duplicate and out-of-order responses")

	const detail = fetchThread(thread.id, signal)
	const [topicCall, repliesCall] = requests.slice(-2)
	assert.deepEqual([topicCall, repliesCall].map(({op, arg}) => [op, arg]), [["topic", thread.id], ["replies", thread.id]])
	const second = {...reply, id: "18414725", text: "换了电池", floor: 14}
	ok(repliesCall, [{...reply, text: "旧版"}, second, reply])
	ok(topicCall, [thread])
	assert.deepEqual(await detail, {topic: {...thread, channel: "v2ex"}, replies: [reply, second]})
	const wrong = fetchThread(thread.id, signal)
	const pendingTopic = requests.at(-2)
	ok(requests.at(-1), [{...reply, topicId: "42"}])
	await assert.rejects(wrong, errorIs("invalid"))
	assert.deepEqual(cancelled, [pendingTopic.requestId])
	const noReplies = fetchThread(thread.id, signal)
	ok(requests.at(-2), [{...thread, replyCount: 0}])
	ok(requests.at(-1), [])
	assert.deepEqual((await noReplies).replies, [])
	const before = requests.length
	await assert.rejects(fetchThread("1266857?topic_id=1", signal), errorIs("invalid"))
	await assert.rejects(searchPodcasts(" ", signal), errorIs("invalid"))
	assert.equal(requests.length, before)
	console.log("PASS V2EX parent checks, deduplicated reply IDs, optional floors, empty rows and paired cancellation")

	const removed = fetchThread(thread.id, signal)
	ok(requests.at(-2), [thread])
	ok(requests.at(-1), [reply, {id:second.id,topicId:thread.id,deleted:true}])
	const snapshot = await removed
	assert.deepEqual(snapshot.deleted, [second.id])
	assert.deepEqual(snapshot.replies, [reply])
	const byAuthor = fetchThread(thread.id, signal)
	ok(requests.at(-2), [{...thread, authorId: "7"}])
	ok(requests.at(-1), [{...reply, authorId: "7"}, {...second, authorId: "8"}])
	const withAuthor = await byAuthor
	assert.equal(withAuthor.replies[0].byAuthor, true)
	assert.equal(withAuthor.replies[1].byAuthor, undefined)
	assert(!JSON.stringify(withAuthor).includes("authorId"))
	assert.equal(topicKey({...thread, channel: "hot"}), topicKey({...thread, channel: "v2ex"}))
	assert.equal(mergeTopics([{...thread, channel: "hot"}, {...thread, channel: "v2ex"}]).length, 1)
	console.log("PASS V2EX hot/latest identity and transient author matching")

	for (const [channel, url] of [
		["gcores", "https://www.gcores.com/radios/1001"], ["douban", "https://movie.douban.com/review/1002/"],
		["ifanr", "https://www.ifanr.com/1003"], ["solidot", "https://www.solidot.org/story?sid=1004"],
	]) {
		assert(validTopic({...article, channel, url}))
		assert(!validTopic({...article, channel}))
	}
	const headlines = fetchChannel("hn", signal)
	ok(requests.at(-1), ["8", "8"])
	await new Promise(resolve => setImmediate(resolve))
	assert.equal(requests.at(-1).op, "hnItem")
	const story = {type: "story", id: "8", children: ["12"], text: "", title: "Test", published, article: "https://example.com/post"}
	ok(requests.at(-1), [story])
	const firstStory = (await headlines)[0]
	assert.equal(firstStory.url, "https://news.ycombinator.com/item?id=8")
	assert(!firstStory.article)
	const wrongParent = feed.newsItem("12", signal, "8")
	ok(requests.at(-1), [{type: "comment", id: "12", parent: "9", text: "abc", children: [], published}])
	await assert.rejects(wrongParent, errorIs("invalid"))
	assert.equal(feed.externalArticle("https://localhost/abc"), undefined)
	assert.equal(feed.externalArticle("https://example.com/post").hostname, "example.com")
	console.log("PASS RSS reading domains, separate HN discussion pages and comment parent checks")

	const source = {...thread, channel: "v2ex"}
	const sample = feed.segment(source, [reply, second])
	const tape = {segments: [sample], mode: "周末磁带", note: "提到小明", redact: "小明,电池"}
	const restored = feed.restoreTape(JSON.parse(JSON.stringify(tape)))
	const prompt = JSON.stringify(feed.tapePrompt(restored))
	assert(!["电池", "小明", reply.id, source.url].some(term => prompt.includes(term)))
	assert(prompt.includes("某人"))
	assert.equal(feed.excerpt(sample, "V2EX").出处, "某人")
	assert(!feed.readableTape({...tape, segments: [{...sample, replies: null}]}))
	assert(!feed.canProduce({...tape, mode: "私人来信"}))
	assert(!feed.canProduce({...tape, mode: "同一件事的两面"}))
	assert.throws(() => feed.restoreTape({...tape, segments: [sample, sample]}))
	assert.throws(() => feed.segment(source, [reply, reply]))
	assert.throws(() => feed.restoreTape({...tape, segments: [{...sample, version: "stale"}]}))
	assert.throws(() => feed.segment(source, [{...reply, topicId: "42"}]))
	const changed = feed.verifyDiscussion(sample, signal)
	ok(requests.at(-2), [thread])
	ok(requests.at(-1), [{...reply, text: "修改过"}, second])
	await assert.rejects(changed, /重新选材/)
	const legacyCheck = feed.verifyDiscussion(feed.segment(thread), signal)
	ok(requests.at(-2), [{...thread, published: "2026-12-24T08:00:00Z"}])
	ok(requests.at(-1), [reply])
	await assert.rejects(legacyCheck, /重新选材/)
	assert(!feed.grounded("第20楼提到了一句话", [reply.text]).includes("20"))
	assert.equal(feed.grounded("原文“换了”", [reply.text]), "原文“换了”")
	console.log("PASS tape redaction, restored version and stale excerpt checks")

	const abort = new AbortController()
	const abandoned = searchPodcasts("旧搜索", abort.signal)
	const stale = requests.at(-1)
	abort.abort()
	await assert.rejects(abandoned, {name: "AbortError"})
	assert.equal(cancelled.at(-1), stale.requestId)
	await assert.rejects(fetchChannel("music", abort.signal), {name: "AbortError"})
	const retry = fetchChannel("music", signal)
	ok(stale, [apple])
	respond(requests.at(-1), {ok: false, code: "limited", retryAfter: 120})
	await assert.rejects(retry, error => errorIs("limited")(error) && error.retryAfter === 120)
	for (const code of ["offline", "timeout", "invalid", "unavailable", "denied", "constructor"]) {
		const request = fetchChannel("godot", signal)
		respond(requests.at(-1), {ok: false, code})
		await assert.rejects(request, errorIs(code === "constructor" ? "invalid" : code))
	}
	const originalTimeout = globalThis.setTimeout
	try {
		globalThis.setTimeout = callback => originalTimeout(callback, 1)
		await assert.rejects(fetchChannel("v2ex", signal), errorIs("timeout"))
		assert.equal(cancelled.at(-1), requests.at(-1).requestId)
	} finally { globalThis.setTimeout = originalTimeout }
	window.NoriFeed.request = () => { throw Error("bridge unavailable") }
	await assert.rejects(fetchChannel("tech", signal), errorIs("unavailable"))
	assert.equal(window.__noriFeedResult, undefined)
	assert.equal(webRequests, 0)
	console.log("PASS abort, stale responses, error codes, lost callbacks and unavailable native bridge never cause fallback requests")
} finally {
	globalThis.fetch = oldFetch
	if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow)
	else delete globalThis.window
}

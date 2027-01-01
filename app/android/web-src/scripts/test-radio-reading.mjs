import assert from "node:assert/strict"
import {createRequire} from "node:module"
import {mkdtemp, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import path from "node:path"
import {pathToFileURL} from "node:url"

const {build} = createRequire(import.meta.resolve("vite"))("esbuild")
const dir = await mkdtemp(path.join(tmpdir(), "nori-reading-"))
const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
const rows = new Map()
let blocked = false
const store = (key, value) => {
	if (blocked) throw Error("No storage")
	if (value === null) rows.delete(key)
	else rows.set(key, value)
}

try {
	Object.defineProperty(globalThis, "localStorage", {configurable: true, value: {
		get length() { return rows.size },
		key: index => [...rows.keys()][index],
		getItem: key => rows.get(key) ?? null,
		setItem: store,
		removeItem: key => store(key, null),
	}})
	const outfile = path.join(dir, "reading.mjs")
	await build({
		stdin: {resolveDir: path.join(import.meta.dirname, ".."), contents: `
			export {citations, locateCitation, segment} from "./src/services/radio/materials"
			export {createReadingLibrary} from "./src/services/radio/reading"
			export {evergreenTopics} from "./src/services/radio/feed"
			export {computed} from "vue"`},
		outfile, bundle: true, format: "esm", platform: "node",
	})
	const {createReadingLibrary, evergreenTopics, computed, citations, locateCitation, segment} = await import(pathToFileURL(outfile))
	const published = "2026-12-23T00:00:00Z"
	const thread = id => ({
		id, published, channel: "v2ex", url: "https://www.v2ex.com/t/" + id, source: "V2EX",
		title: "主题", category: "问与答", summary: "摘要",
	})
	const t = thread("1266857")
	const reply = (id, text = "不应落盘的回复" + id) => ({topicId: t.id, id, text, published})
	const [a, b, c, d] = ["18414461", "18414725", "3", "4"].map(id => reply(id))
	const b2 = reply(b.id, "改过的回复")
	const material = segment(t,[a,b])
	const [link] = citations("她说「" + b.text + "」", [material])
	assert.equal(locateCitation(link,t,[b,a]), b.id)
	assert.equal(locateCitation({...link,segment:{...material,version:"stale"}},t,[a,b]), undefined)
	assert.equal(locateCitation(link,t,[a,b2]), undefined)
	assert.equal(locateCitation(link,t,[a]), undefined)
	assert.equal(locateCitation(link,thread("1"),[b]), undefined)
	assert.deepEqual(citations("「不应落盘」和「无证据的内容」", [material]), [])
	console.log("PASS 引用原句换序定位，缺页、改稿、跨主题和歧义不跳转")
	const none = {first: false, added: [], edited: [], removed: []}
	const first = {...none, first: true}
	rows.set("radio.feed.v1", "old")
	rows.set("radio.interests.v1", "interests")
	let lib = createReadingLibrary()
	const saved = computed(() => lib.isSaved(t))
	const tracked = computed(() => lib.isTracked(t))
	assert.equal(saved.value, false)
	assert.equal(tracked.value, false)
	assert.deepEqual(lib.updateThread(t, [a, b, c], true), first)
	assert.equal(rows.size, 2)
	lib.toggleSaved({...t, replies: [a]})
	assert.equal(saved.value, true)
	assert.equal(tracked.value, false)
	lib.toggleTrack(t)
	lib.toggleSaved(evergreenTopics[0])
	lib.toggleSaved(evergreenTopics[1])
	assert.equal(tracked.value, true)
	assert.deepEqual(lib.updateThread(t, [a, b, c], true), first)
	assert.deepEqual(lib.unread(t), [])
	lib.markSeen(t, [a.id, b.id])
	lib.setAnchor(t, b.id, -19)
	lib = createReadingLibrary()
	assert.deepEqual(lib.anchor(t), {id: b.id, offset: -19})
	assert.deepEqual(lib.tracks.map(item => item.id), [t.id])
	assert.equal(lib.books.length, 3)
	assert(lib.isSaved({...t, title: "新标题"}))
	console.log("PASS 追帖与收藏独立响应，常青选题、阅读位置、已追踪主题可重启恢复")

	const unread = computed(() => lib.unread(t))
	assert.deepEqual(unread.value, [])
	assert.deepEqual(lib.updateThread(t, [b2, a, d, d], true), {
		first: false, added: [d.id], edited: [b.id], removed: [c.id],
	})
	assert.deepEqual(unread.value, [d.id])
	assert.deepEqual(lib.updateThread(t, [a, d, b2], true), none)
	lib = createReadingLibrary()
	assert.deepEqual(lib.unread(t), [d.id])
	lib.markSeen(t, [a.id, "9999"])
	assert.deepEqual(lib.unread(t), [d.id])
	lib.markSeen(t, [d.id])
	assert.deepEqual(createReadingLibrary().unread(t), [])
	assert.deepEqual(lib.updateThread(t, [c, d, b2], true), {...none, removed: [a.id]})
	assert.deepEqual(lib.updateThread(t, [a, c, d, b2], true), none)
	assert(!JSON.stringify([...rows]).includes("回复"))
	assert.equal(rows.get("radio.feed.v1"), "old")
	assert.equal(rows.get("radio.interests.v1"), "interests")
	console.log("PASS 完整快照依回复 ID 去重、判修订和不可见，重现不重计，未读只按展示消除，正文不落盘")

	lib.setAnchor(t, d.id, -42)
	assert.deepEqual(lib.updateThread(t, [b2], false), none)
	assert.deepEqual(lib.anchor(t), {id: d.id, offset: -42})
	assert.deepEqual(lib.updateThread(t, [a, {...d, topicId: "12"}], true), none)
	assert.deepEqual(lib.updateThread({...t, replyCount: 4}, [a, a], true), none)
	assert.deepEqual(lib.updateThread(t, [a, b2, c], true), {...none, removed: [d.id]})
	assert.equal(lib.anchor(t).id, c.id)
	lib.toggleTrack(t)
	assert.equal(lib.isTracked(t), false)
	assert.equal(lib.isSaved(t), true)
	assert.equal(createReadingLibrary().anchor(t), undefined)
	lib.toggleTrack(t)
	assert.deepEqual(lib.updateThread(t, [a], false), first)
	assert.deepEqual(lib.updateThread(t, [a, b], true), none)
	assert.deepEqual(lib.updateThread(t, [c, c], false), {...none, added: [c.id]})
	assert.deepEqual(lib.updateThread(t, [d, c, a, b], true), {...none, added: [d.id]})
	assert.deepEqual(lib.unread(t).sort(), [c.id, d.id])
	console.log("PASS 缺页与跨主题数据不推断删除，首次缺页不误报新增，取消追踪清除位置，锚点移至相邻项")

	blocked = true
	lib.toggleSaved(t)
	assert(lib.error && lib.isSaved(t))
	lib.toggleTrack(t)
	assert(lib.error && lib.isTracked(t))
	lib.markSeen(t, [d.id])
	assert.deepEqual(lib.unread(t).sort(), [c.id, d.id])
	lib.setAnchor(t, b.id, -90)
	assert.equal(lib.anchor(t), undefined)
	assert.deepEqual(lib.updateThread(t, [], true), first)
	blocked = false
	assert.deepEqual(lib.updateThread(t, [], true).removed.sort(), [a.id, b.id, c.id, d.id].sort())
	assert.equal(lib.error, "")
	lib.toggleSaved(t)
	assert(!lib.isSaved(t) && lib.isTracked(t))
	assert.deepEqual(lib.updateThread(t, [a], true), none)
	lib.toggleTrack(t)
	lib.toggleTrack(t)
	assert.deepEqual(lib.updateThread(t, [], true), first)
	assert.deepEqual(lib.updateThread(t, [a], true), {...none, added: [a.id]})
	console.log("PASS 存储失败不提前改变收藏、追帖、未读或基线，完整空楼能追踪第一条回复")

	const bookKey = [...rows.keys()].find(key => key.endsWith(".books"))
	const trackKey = [...rows.keys()].find(key => key.endsWith(t.id))
	rows.set(bookKey, "[")
	rows.set(trackKey, JSON.stringify({...JSON.parse(rows.get(trackKey)), topic: {...t, url: "https://example.com"}}))
	const snapshot = [...rows]
	lib = createReadingLibrary()
	assert(lib.error)
	assert.equal(lib.books.length, 0)
	assert.equal(lib.tracks.length, 0)
	lib.toggleTrack(t)
	lib.toggleSaved(t)
	assert(lib.error)
	assert.deepEqual([...rows], snapshot)
	lib.toggleTrack(thread("123"))
	assert(lib.isTracked(thread("123")))
	console.log("PASS 损坏或原站不匹配的记录不被展示、覆盖，其他主题仍可单独追踪")

	rows.clear()
	lib = createReadingLibrary()
	lib.toggleTrack(t)
	lib.toggleSaved(t)
	for (let i = 1; i <= 200; i++) {
		const item = thread(String(i))
		lib.toggleSaved(item)
		if (i <= 50) lib.toggleTrack(item)
		if (i === 50) assert.match(lib.error, /追帖已满/)
	}
	assert.match(lib.error, /收藏已满/)
	lib = createReadingLibrary()
	assert.equal(lib.tracks.length, 50)
	assert.equal(lib.books.length, 200)
	assert(lib.isTracked(t) && lib.isSaved(t))
	lib.updateThread(t, [a], true)
	for (let i = 0; i < 3; i++) {
		const page = Array.from({length: 500}, (_, j) => reply(String(500 * i + j + 1)))
		lib.updateThread(t, page, false)
	}
	assert.match(lib.error, /超出/)
	assert.equal(createReadingLibrary().unread(t).length, 1000)
	console.log("PASS 达到本机容量时保留已收藏的早期主题、追帖与上次成功保存的进度")
} finally {
	if (storage) Object.defineProperty(globalThis, "localStorage", storage)
	else delete globalThis.localStorage
	await rm(dir, {recursive: true, force: true})
}

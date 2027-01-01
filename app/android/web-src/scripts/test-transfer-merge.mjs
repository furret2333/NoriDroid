import assert from "node:assert/strict"
import {createRequire} from "node:module"
import {mkdtemp, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import path from "node:path"
import {pathToFileURL} from "node:url"

const {build} = createRequire(import.meta.resolve("vite"))("esbuild")
const dir = await mkdtemp(path.join(tmpdir(), "nori-transfer-merge-"))
const previous = ["window","localStorage","indexedDB"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
const mock = (name, value) => Object.defineProperty(globalThis, name, {value, configurable: true})
const raw = JSON.stringify
const preferences = {
	getItem(name) { return this[name] ?? null },
	setItem(name, value) { this[name] = value },
	removeItem(name) { delete this[name] },
}
const files = new Map(), library = new Map(), audio = new Map()
const database = {
	transaction(stores, mode) {
		assert.equal(mode, "readonly")
		const tx = {
			objectStore(name) {
				assert(stores.includes(name))
				return {
					getAll: () => ({result: structuredClone([...library.values()])}),
					get: key => ({result: structuredClone(name === "episodes" ? library.get(key) : audio.get(raw(key)))}),
				}
			},
		}
		queueMicrotask(() => tx.oncomplete())
		return tx
	},
}
const empty = {v: 2, days: {}, total: {focusMin: 0, countUpMin: 0, done: 0}, best: {dayMin: 0, streak: 0}}
const focus = stats => raw({kind: "nori-pomodoro", version: 1, stats})
const ledger = {...empty, legacyImported: true, lastEventSeq: 33}
const blocked = "PRIVATE_PAYLOAD"
const noPrivate = value => assert(!raw(value).includes(blocked), "备份泄漏了非迁移字段")
try {
	mock("localStorage", preferences)
	mock("window", {NoriChat: {readFile: name => files.get(name) ?? "", pomoStats: () => raw(ledger)},
		addEventListener() {}, removeEventListener() {}})
	mock("indexedDB", {open() {
		const request = {result: database}
		queueMicrotask(() => request.onsuccess())
		return request
	}})
	const outfile = path.join(dir, "merge.mjs")
	await build({
		stdin: {resolveDir: path.join(import.meta.dirname, ".."), contents: `
			export * from "./src/services/transfer/merge"
			export * from "./src/services/transfer/comparison"
			export {preview, verifyPreview} from "./src/services/transfer/restore"
			export {inventory, portableEpisode, read} from "./src/services/transfer/inventory"
			export {memoryContentKey} from "./src/services/memory/core"
			export {evergreenTopics} from "./src/services/radio/feed"
		`},
		outfile, bundle: true, format: "esm", platform: "node",
	})
	const {preview, verifyPreview, omittedPrograms, catalogName, mergeData, memoryUndo, snapshotData, inventory, portableEpisode, read,
		focusSnapshot, memoryContentKey, evergreenTopics} = await import(pathToFileURL(outfile))
	const merge = (name, local, incoming) => JSON.parse(mergeData(name, local ? raw(local) : "", raw(incoming)))
	const chat = {v: 1, cutoff: 5, msgs: [{id: "a", role: "user", content: "本机", ts: 8,
		memoryWork: {generation: "a", pending: ["goal"], lease: {token: blocked, expires: 20}}}], trimmedIds: ["b"]}
	const reply = {role: "assistant", ts: 11, content: "原句", alternatives: ["另一个版本"], parts: [blocked],
		memoryWork: {lease: {token: blocked}}, extra: blocked}
	const older = {v: 1, msgs: ["a","b","c"].map(id => ({...reply,id})), trimmedIds: ["d","a"],
		trimmedExperiences: [{id: "d", proof: "proof"}]}
	const merged = merge("chat.json", chat, older)
	assert.deepEqual(merged.msgs.map(m => m.id), ["a","c"])
	assert.deepEqual(merged.msgs[0], chat.msgs[0])
	noPrivate(merged.msgs[1])
	assert.deepEqual(merged.msgs[1].alternatives, reply.alternatives)
	assert.deepEqual(merged.trimmedIds, ["b","d"])
	assert.deepEqual(merged.trimmedExperiences, older.trimmedExperiences)
	assert.deepEqual(merge("chat.json", merged, [{...reply,id: "d"}, {...reply,id: "early",ts: 1}]), merged)
	assert.throws(() => merge("chat.json", {...chat,trimmedIds: [null]}, older))
	assert.throws(() => merge("chat.json", chat, [{...reply,ts: "bad"}]))
	const legacy = merge("chat.json", null, [{role: "user", content: "没有时间的旧消息"}])
	assert(legacy.msgs[0].id.startsWith("legacy:unknown:"))
	assert.equal(merge("chat.json", {v: 1, msgs: []}, {...older, cutoff: 5}).cutoff, 5)
	noPrivate(snapshotData("chat.json", raw(chat)))
	const entry = {date: "2026-01-01", mood: "平静", msgCount: 1, createdAt: 1, content: "本机日记", extra: blocked}
	const diary = {schemaVersion: 1, entries: [entry], suppressed: {"2026-01-02": 0}, revision: 4}
	const diaries = merge("nori-diary.json", diary, {entries: [{...entry, date: "2026-01-02"}],
		suppressed: {"2026-01-01": 1,"2026-01-03": 2}})
	assert.equal(diaries.revision, 5)
	assert.deepEqual(diaries.entries.map(e => e.date), ["2026-01-01"])
	assert.deepEqual(diaries.suppressed, {"2026-01-02": 0,"2026-01-03": 2})
	noPrivate(diaries)

	const mark = {messageId: "c", segment: 1, text: "本机收藏", version: "v1", ts: 1}
	const saved = {version: 1, items: [mark]}
	assert.deepEqual(merge("chat-bookmarks.json", saved, {version: 1, items: [{...mark, text: "旧文"}]}), saved)
	assert.throws(() => merge("chat-bookmarks.json", {version: 1,items: [{...mark,segment: -1}]}, saved))
	assert.throws(() => merge("chat-bookmarks.json", saved, {version: 1,items: [{...mark,messageId: ""}]}))
	const continuation = {v: 1, note: "下次接着聊", meta: {revision: 2, status: "active", initiator: "user",
		eligible: 5, created: 3, source: {kind: "radio", id: "nori", version: "v1", private: blocked}}}
	noPrivate(merge("continuation.json", null, continuation))
	assert.throws(() => merge("continuation.json", null, {...continuation, meta: {...continuation.meta, source: {kind: "bad"}}}))
	assert.equal(merge("continuation.json", {v: 1, note: null}, continuation).note, null)

	const base = {schemaVersion: 2, revision: 3, memories: [], summaries: [], summarizedMsgCount: 0}
	const key = memoryContentKey("我喜欢猫")
	const purged = {id: "gone", key, at: 5, state: "purged"}
	const tombs = {...base, tombstones: [{id: "gone", at: 5}], contentActions: [purged], suppressedSummaryIds: ["old"]}
	const record = {id: "gone", content: "我喜欢猫", createdAt: 1, updatedAt: 2}
	const added = {id: "new", content: "爱好摄影", sourceMessages: [{id: "u", revision: 2, textVersion: "v2",
		ranges: [{start: 1, end: 4, extra: blocked}], extra: blocked}], extra: blocked}
	const retired = {id: "old", content: "旧内容", createdAt: 1, msgCount: 2, tokenCount: 2}
	const backup = {...base, memories: [record, {...record,id: "copy"}, added], summaries: [retired],
		contentActions: [{...purged, state: "restored", at: 10}, {...purged, state: "authorized", id: "copy", at: 12}],
		blocks: [{id: "block", topic: "摄影", summary: "光线", itemIds: ["gone","new"], fromTs: 1, toTs: 2,
			msgCount: 1, createdAt: 2, extra: blocked}], exampleSet: {builtAt: 1, basedOn: 1, pos: [blocked], neg: []}}
	const restored = merge("memory.json", tombs, backup)
	noPrivate(restored)
	assert.equal(restored.revision, 4)
	assert.deepEqual(restored.memories.map(m => m.id), ["new"])
	assert.equal(restored.memories[0].sourceMessages[0].textVersion, "v2")
	assert.deepEqual(restored.blocks[0].itemIds, ["new"])
	assert.deepEqual(restored.summaries, [])
	assert.equal(restored.contentActions[0].state, "purged")
	assert.deepEqual(merge("memory.json", restored, backup), restored)
	assert.deepEqual(merge("memory.json", tombs, {...base, deletedBin: [{...record,deletedAt: 99}]}), tombs)
	const erased = {...tombs, contentActions: [{...purged, sourceMessages: [{id: "u"}]}]}
	assert.deepEqual(merge("memory.json", erased, {...base, memories: [added]}), erased)
	assert.deepEqual(merge("memory.json", null, {...tombs, summaries: [retired]}).summaries, [])
	assert.throws(() => merge("memory.json", tombs, {...backup,resetAt: 8}))
	assert.throws(() => merge("memory.json", {...base,resetAt: 8,resetId: "same"}, {...base,resetAt: 7,resetId: "same"}))
	assert.throws(() => merge("memory.json", {...base,contentActions: [purged]}, {...backup,resetId: "other"}))
	for (const bad of [{tombstones: [{id: "gone"}]}, {contentActions: [{...purged,key: null}]},
		{suppressedSummaryIds: [null]}, {summaries: [{...retired, evidence: {ids: [false],keys: []}}]}]) {
		assert.throws(() => merge("memory.json", base, {...base,...bad}))
		assert.throws(() => merge("memory.json", {...base,...bad}, backup))
	}
	const local = {...base, memories: [{...record, content: "本机改正了"}]}
	assert.equal(merge("memory.json", local, {...backup,memories: [{...record,updatedAt: 100},added]}).memories[0].content, "本机改正了")
	const migrated = merge("memory.json", null, {...tombs, resetAt: 12, resetId: "remote", memories: [record]})
	assert.equal(migrated.memories.length, 0)
	assert.equal(migrated.resetId, "remote")
	const undo = JSON.parse(memoryUndo(raw(tombs), raw({...migrated, resetAt: Date.now() + 100000})))
	assert(undo.resetAt > Date.now() + 50000)
	assert(undo.resetId && undo.resetId !== migrated.resetId)
	assert.equal(undo.revision, migrated.revision + 1)
	assert.equal(undo.contentActions[0].state, "purged")
	assert.deepEqual(JSON.parse(memoryUndo("", raw(restored))).memories, [])

	const incoming = {...ledger, days: {"2026-01-03": {done: 1, focusMin: 4, ignored: blocked},
		"2026-01-02": {focusMin: 2}}, total: {focusMin: 6, countUpMin: 0, done: 1}, celebrated: {streak3: 1}}
	const canonical = JSON.parse(focusSnapshot(focus(incoming)))
	noPrivate(canonical)
	assert.deepEqual(canonical.stats.best, {dayMin: 4, streak: 2})
	assert(!("legacyImported" in canonical.stats) && !("lastEventSeq" in canonical.stats))
	assert.equal(focusSnapshot(raw(canonical)), raw(canonical))
	assert.equal(mergeData("focus", focus(empty), focus(incoming)), raw(canonical))
	for (const active of [{days: {"2026-01-01": {done: 1}}}, {total: {...empty.total,focusMin: 10}},
		{best: {...empty.best,streak: 1}}, {celebrated: {streak3: 1}}]) {
		const local = focusSnapshot(focus({...empty,...active}))
		assert.equal(mergeData("focus", local, focus(incoming)), local)
	}
	assert.throws(() => mergeData("focus", focus(empty), focus({...empty, best: undefined})))
	assert.throws(() => mergeData("settings.json", "{}", raw({uiFont: "bad"})))
	assert.throws(() => mergeData("settings.json", "{}", raw({baseUrl: blocked})))
	assert.throws(() => mergeData("settings.json", "{}", raw({bubbleScale: 100})))
	noPrivate(merge("settings.json", {apiKey: blocked, bubbleScale: 1}, {bubbleScale: 1}))
	assert.deepEqual(merge("settings.json", {bubbleScale: 1}, {bubbleScale: 1.1, ttsVolume: 0}), {bubbleScale: 1,ttsVolume: 0})

	const topic = {id: "13", channel: "v2ex", source: "V2EX", url: "https://www.v2ex.com/t/13",
		published: "2026-01-01T10:00:00Z", category: "讨论", title: "主题", summary: "简介", extra: blocked}
	const track = "radio.reading.v1.thread.13"
	preferences[track] = raw({topic, started: 1, hasBaseline: false, replies: [blocked]})
	preferences["radio.preferences.v1"] = raw({extra: ["hn"], muted: [], less: [], follow: [], seen: [blocked], hideRead: true, taste: 0})
	preferences["nori.character.v1.abc"] = raw({sketch: "", interest: "", plan: "", page: 2, updated: 1, shown: 0, extra: blocked})
	preferences["radio.feed.v2"] = blocked
	preferences["radio.draft"] = blocked
	assert.throws(() => mergeData("radio.reading.v1.thread.14", "", preferences[track]))
	noPrivate(merge("radio.reading.v1.books", null, [topic,{...evergreenTopics[0],extra: blocked}]))
	const episode = {id: "e", title: "给你的节目", format: "深夜电台", minutes: 3, position: 1, lastHeard: 2, voiceKey: blocked,
		chapters: [{text: "第一章", title: "开场", seconds: 2, extra: blocked}], source: topic, extra: blocked}
	noPrivate(portableEpisode(episode))
	assert.throws(() => portableEpisode({...episode, id: "../"}))
	assert.throws(() => portableEpisode({...episode, tape: {mode: "bad"}}))
	library.set("bad", {...episode,id: "bad",chapters: []})
	library.set("e", episode)
	audio.set(raw(["e",0]), new Blob([new Uint8Array([1,2,3])]))
	files.set("chat.json", raw(chat))
	files.set("settings.json", raw({apiKey: blocked, uiFont: "system", baseUrl: blocked, ttsVolume: 0.5}))
	files.set("memory.json", raw(backup))
	files.set("nori-diary.json", raw(diary))
	files.set("chat-bookmarks.json", raw(saved))
	files.set("continuation.json", raw(continuation))
	const rows = await inventory()
	const row = id => rows.find(r => r.id === id)
	assert.equal(row("settings.json").count, 2)
	assert.equal(row("reading").count, 2)
	assert.equal(row("character").count, 1)
	assert.equal(row("episode.e").count, 1)
	assert(rows.some(r => r.error && r.id.startsWith("damaged-")))
	for (const id of ["chat.json","settings.json","memory.json","nori-diary.json","chat-bookmarks.json",
		"continuation.json","focus","reading","character","episode.e"]) {
		noPrivate(await row(id).collect(false))
	}
	const program = async withAudio => JSON.parse((await row("episode.e").collect(withAudio))[0].raw)
	const newShow = await program(false)
	newShow.episode.id = "second"
	newShow.episode.chapters[0].text = "另一个版本"
	const copy = {name:"episode.second", raw: raw(newShow)}
	const [duplicate] = await preview([copy])
	assert(duplicate.conflict && duplicate.after)
	assert.match(duplicate.details.join(" "), /无音频.*同名不同 ID.*稿件不同/)
	await verifyPreview([duplicate])
	library.set("second", newShow.episode)
	await assert.rejects(verifyPreview([duplicate]), /已变化/)
	assert(!(await preview([copy]))[0].after)
	library.delete("second")
	assert.deepEqual(omittedPrograms([copy,{name:catalogName,raw:raw([{id:"episode.e",label:"旧作"}])}]), ["未打包 · 旧作"])
	assert.match(omittedPrograms([copy])[0], /无法列出/)
	assert.equal((await program(false)).episode.position, 0)
	assert.equal((await program(false)).episode.chapters[0].seconds, 0)
	assert.deepEqual((await program(true)).audio, {0: "AQID"})
	assert.equal((await program(true)).episode.position, 1)
	audio.clear()
	await assert.rejects(row("episode.e").collect(true), /变化/)
	library.get("e").title = "另一个版本"
	await assert.rejects(row("episode.e").collect(false), /更新/)
	preferences["radio.interests.v1"] = raw(["电影"])
	await assert.rejects(row("reading").collect(false), /变化/)
	files.set("chat.json", raw(older))
	await assert.rejects(row("chat.json").collect(false), /变化/)
	files.set("memory.json", "{" + blocked)
	ledger.legacyImported = false
	assert.throws(() => read("focus"))
	const damaged = await inventory()
	const badMemory = damaged.find(r => r.id === "memory.json")
	assert(badMemory.error && !badMemory.collect)
	noPrivate(badMemory)
	assert(damaged.find(r => r.id === "focus").error)
	console.log("PASS transfer merge rules, deletion receipts, projected inventory and episode snapshots")
} finally {
	for (const [name, desc] of previous) {
		if (desc) Object.defineProperty(globalThis, name, desc)
		else delete globalThis[name]
	}
	await rm(dir, {recursive: true, force: true})
}

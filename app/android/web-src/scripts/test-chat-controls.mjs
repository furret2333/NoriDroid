import assert from "node:assert/strict"
import {createRequire} from "node:module"
import {mkdtemp, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import path from "node:path"
import {pathToFileURL} from "node:url"

const {build} = createRequire(import.meta.resolve("vite"))("esbuild")
const dir = await mkdtemp(path.join(tmpdir(), "nori-chat-controls-"))
const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
const beforeWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const beforeDatabase = Object.getOwnPropertyDescriptor(globalThis, "indexedDB")
const time = Date.now
const files = new Map(), preferences = new Map()
const native = {
	readFile: name => files.get(name) || "",
	writeFile: (name, value) => { files.set(name, value); return "ok" },
	writeFileIfUnchanged: (name, old, value) => native.readFile(name) === old ? native.writeFile(name, value) : "conflict",
}
try {
	Object.defineProperty(globalThis, "localStorage", {configurable: true, value: {
		getItem: name => preferences.get(name) ?? null,
		setItem: (name, value) => preferences.set(name, value),
		removeItem: name => preferences.delete(name),
	}})
	Object.defineProperty(globalThis, "window", {configurable: true, value: {
		NoriChat: native, confirm: () => true, addEventListener() {}, removeEventListener() {},
	}})
	const outfile = path.join(dir, "controls.mjs")
	await build({
		stdin: {resolveDir: path.join(import.meta.dirname, ".."), contents: `
			export * from "./src/services/chat/replyStyle"
			export * from "./src/services/chat/continuation"
			export {checkTurn, guardTurn, trackRadioResume} from "./src/composables/useChatControls"
			export {effectScope, ref} from "vue"
			export {sourceVersion} from "./src/services/chat/history"
			export {createChatMessage, acceptChatMessage, loadChat, discardChatMessages, appendReplyAlternative, saveCustomPersona, personaPrompt} from "./src/services/chat"
		`},
		outfile, bundle: true, format: "esm", platform: "node",
	})
	const api = await import(pathToFileURL(outfile))
	const {replyStyle, stylePrompt, saveContinuationNote, createContinuationInput, continuationLine, continuationFresh,
		readContinuation, commitContinuation} = api
	const prompt = "今天画了两个小时，还是觉得哪里不对"
	const choices = Object.keys(api.styleNames).map(key => replyStyle(key, prompt))
	assert.equal(choices.length, 7)
	assert.equal(new Set(choices.map(stylePrompt)).size, 7)
	const quiet = choices.at(-1)
	assert(!quiet.text && !quiet.speech && !quiet.ambient && !quiet.questions)
	const listen = replyStyle("solve", "别给建议")
	assert(!listen.questions && !listen.ambient)
	assert.equal(listen.mode, "listen")
	assert.equal(replyStyle("listen", "直接给步骤").mode, "solve")
	assert.equal(replyStyle("solve", "别问了").questions, false)
	assert.equal(replyStyle("listen", "只说一步").length, "只说一步")
	assert.deepEqual(replyStyle("natural", "继续刚才的", listen), listen)
	assert.equal(replyStyle("natural", "她说“别给建议”").mode, "natural")
	assert.equal(replyStyle("natural", "别朗读").speech, false)
	assert.equal(api.silenceCommand("两个窗口都安静"), true)
	assert.equal(api.silenceCommand("解除全局安静"), false)
	assert.equal(api.silenceCommand("全局静音吗？"), undefined)
	console.log("PASS 六种回应和自然模式分别生效，临时改口与引语分离")

	const main = createContinuationInput()
	const bubble = createContinuationInput()
	let now = new Date(2026, 11, 23, 23, 58).getTime()
	Date.now = () => now
	assert.equal(main("下次帮我看左眼高光").draft, "")
	const previous = readContinuation()
	assert.equal(previous.note, "看左眼高光")
	assert.equal(continuationLine(previous), "")
	now += 180000
	assert.match(continuationLine(readContinuation()), /新版/)
	api.markContinuationShown(previous)
	assert.equal(continuationLine(readContinuation()), "")
	const resumed = bubble("接着上次")
	assert.equal(resumed.draft, "看左眼高光")
	assert(continuationFresh(resumed.resumed))
	assert.equal(main("已经改完了，现在只想看配色"), null)
	assert.equal(readContinuation().meta.status, "ended")
	assert.equal(continuationFresh(resumed.resumed), false)
	assert.equal(commitContinuation(previous, "旧窗口").status, "conflict")
	assert.equal(createContinuationInput()("接着上次").draft, "")
	saveContinuationNote("看左眼高光")
	const original = readContinuation()
	assert.equal(commitContinuation(original, original.note, "shelved").status, "ok")
	assert.equal(api.peekContinuationNote(), null)
	assert.equal(commitContinuation(readContinuation(), original.note).status, "ok")
	const recallAgain = main("接着上次")
	assert.equal(commitContinuation(readContinuation(), null).status, "ok")
	saveContinuationNote(original.note)
	assert.equal(continuationFresh(recallAgain.resumed), false)
	assert.match(main("已经改完").feedback, /变更/)
	files.set("continuation.json", JSON.stringify({v: 1, note: "旧版本"}))
	assert.equal(api.peekContinuationNote(), "旧版本")
	files.set("continuation.json", "bad data")
	assert("error" in readContinuation())
	saveContinuationNote("新内容")
	assert.equal(files.get("continuation.json"), "bad data")
	files.delete("continuation.json")
	console.log("PASS 跨天、重启、改口、双窗冲突、搁置与同文重建均按版本核对")

	const question = api.createChatMessage("user", "一起看看")
	const answer = {...api.createChatMessage("assistant", "保留这句话"), id: question.id + ":reply"}
	assert(api.acceptChatMessage(question))
	assert(api.acceptChatMessage(answer))
	const source = {kind: "message", id: answer.id, version: api.sourceVersion(answer)}
	saveContinuationNote(answer.content, source)
	const beforeRemoval = bubble("接着上次")
	assert(continuationFresh(beforeRemoval.resumed))
	assert(api.appendReplyAlternative(answer, "换个说法"))
	assert.equal(api.loadChat(false).length, 2)
	assert.equal(api.loadChat(false)[1].content, answer.content)
	assert.deepEqual(api.loadChat(false)[1].alternatives, ["换个说法"])
	assert(continuationFresh(beforeRemoval.resumed))
	assert(api.discardChatMessages([answer.id], []))
	assert(!continuationFresh(beforeRemoval.resumed))
	assert(!api.appendReplyAlternative(answer, "失效版本"))
	assert.equal(api.loadChat(false).length, 1)
	const caption = api.createChatMessage("user", "[图片] 改一下高光")
	assert(api.acceptChatMessage(caption))
	api.saveArtworkNote(caption)
	const recalledArt = bubble("接着上次")
	assert.equal(recalledArt.draft, "改一下高光")
	assert(continuationFresh(recalledArt.resumed))
	const journalBefore = files.get("chat.json")
	const journalNow = JSON.parse(journalBefore)
	journalNow.msgs.find(row => row.id === caption.id).content = "[图片] 改背景"
	files.set("chat.json", JSON.stringify(journalNow))
	assert(!continuationFresh(recalledArt.resumed))
	files.set("chat.json", journalBefore)
	assert(api.discardChatMessages([caption.id], []))
	assert(!continuationFresh(recalledArt.resumed))
	assert(!main("接着上次").resumed)
	main("下次接着聊：看新配色", false, api.singleUseArtwork)
	assert.equal(bubble("接着上次").draft, "看新配色")
	assert(!files.get("continuation.json").includes("data:image"))
	console.log("PASS 图片说明删除使双窗旧草稿失效，一次性图片只留文字")
	console.log("PASS 改写附着原回复，删除来源使接续和改写立即失效")

	{
		const episode = {id: "ep-1", title: "海边", format: "小小剧场", chapters: [
			{title: "开场", text: "第一段私密原文", seconds: 4}, {title: "结尾", text: "第二段私密原文", seconds: 3},
		], position: 0}
		let stored = structuredClone(episode)
		const db = {
			transaction(stores, mode) {
				assert.deepEqual(stores, ["episodes"])
				assert.equal(mode, "readonly")
				const tx = {objectStore() {
					return {get: id => ({result: id === stored?.id ? structuredClone(stored) : undefined})}
				}}
				queueMicrotask(() => tx.oncomplete())
				return tx
			},
		}
		Object.defineProperty(globalThis, "indexedDB", {configurable: true, value: {open() {
			const request = {result: db}
			queueMicrotask(() => request.onsuccess())
			return request
		}}})
		assert.equal((await api.saveRadioContinuation(episode, 1)).draft, "")
		const saved = readContinuation()
		assert.match(saved.note, /海边.*第 2 章.*虚构/)
		assert.doesNotMatch(saved.raw, /私密原文|结尾/)
		assert.equal(saved.meta.source.kind, "radio")
		assert.equal(api.peekContinuationNote(), null)
		const later = () => new Promise(resolve => setImmediate(resolve))
		const scope = api.effectScope()
		const draft = api.ref("接着上次"), linked = api.ref(), error = api.ref("")
		const ready = scope.run(() => api.trackRadioResume(draft, linked, error))
		const recall = bubble("接着上次")
		assert.equal(recall.draft, undefined)
		linked.value = recall.resumed
		const turn = () => ({style: listen, resumed: ready.value ?? linked.value, checkedRadio: ready.value})
		assert.throws(() => api.checkTurn(turn()), /正在核对/)
		await later()
		assert.equal(draft.value, saved.note)
		const queued = turn()
		api.checkTurn(queued)
		let prepared = 0, rejected = 0
		const dispatch = api.guardTurn({prepareMessages: () => { prepared++; return [] }}, queued, () => { rejected++ })
		stored.chapters[0].text = "另一章修改"
		stored.chapters[1].seconds = 0
		stored.position = 2
		assert.deepEqual(await dispatch.prepareMessages(), [])
		stored.chapters[1].text = "同名章节改稿"
		await assert.rejects(dispatch.prepareMessages(), /原节目/)
		assert.equal(prepared, 1)
		assert.equal(rejected, 1)
		assert.equal((await api.saveRadioContinuation(episode, 1)).draft, undefined)
		assert.equal(readContinuation().raw, saved.raw)
		stored = undefined
		await assert.rejects(dispatch.prepareMessages(), /原节目/)
		assert.equal(rejected, 2)
		draft.value = "原有输入"
		linked.value = main("接着上次").resumed
		await later()
		assert.equal(draft.value, "原有输入")
		assert.equal(ready.value, undefined)
		assert.match(error.value, /原节目/)
		stored = structuredClone(episode)
		linked.value = main("接着上次").resumed
		draft.value = "在等待时新输入"
		await later()
		assert.equal(draft.value, "在等待时新输入")
		assert.equal(linked.value, undefined)
		linked.value = queued.resumed
		await later()
		assert.equal(draft.value, "在等待时新输入")
		assert.equal(ready.value, queued.resumed)
		const waiting = dispatch.prepareMessages()
		saveContinuationNote("另一个窗口写入")
		await assert.rejects(waiting, /原节目|已变化/)
		assert.throws(() => api.checkTurn(queued), /已变化/)
		scope.stop()
		console.log("PASS 节目接续只留短说明，取回及派发复核选章、改稿、删除、等待时的输入及跨窗替换")
	}
	preferences.set("nori.character.v1.legacy", JSON.stringify({plan: "旧计划"}))
	api.saveCustomPersona("角色 A")
	assert.equal(api.personaPrompt(), "角色 A")
	api.saveCustomPersona("角色 B")
	assert.equal(api.personaPrompt(), "角色 B")
	assert.equal(preferences.get("nori.character.v1.legacy"), JSON.stringify({plan: "旧计划"}))
	console.log("PASS 切换人设只使用当前文案，保留旧版角色资料")
} finally {
	Date.now = time
	if (before) Object.defineProperty(globalThis, "localStorage", before)
	else delete globalThis.localStorage
	if (beforeWindow) Object.defineProperty(globalThis, "window", beforeWindow)
	else delete globalThis.window
	if (beforeDatabase) Object.defineProperty(globalThis, "indexedDB", beforeDatabase)
	else delete globalThis.indexedDB
	await rm(dir, {recursive: true, force: true})
}

// Authorised test fixtures are synthetic. No real picker, user profile or remote services.
import assert from "node:assert/strict"
import {createRequire} from "node:module"
import path from "node:path"
import "./test-transfer-merge.mjs"

const {build} = createRequire(import.meta.resolve("vite"))("esbuild")
const bundle = await build({
	stdin: {resolveDir: path.join(import.meta.dirname, ".."), contents: [
		'export * from "./src/services/transfer/archive"',
		'export * from "./src/services/transfer/journal"',
	].join("\n")},
	bundle: true, write: false, platform: "node", format: "esm",
})
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"))
const rows = [
	{name: "chat.json", raw: JSON.stringify({v: 1, msgs: [], cutoff: 0})},
	{name: "continuation.json", raw: JSON.stringify({v: 1, note: "下次看左眼高光 🌙"})},
]
api.checkAudioSize(36_000_000, false)
assert.throws(() => api.checkAudioSize(36_000_000, true), /分批/)
assert.throws(() => api.checkAudioSize(48_000_000, false), /分批/)
assert.deepEqual(api.references({name: "continuation.json", raw: JSON.stringify({
	meta: {source: {kind: "radio", id: "show-1", version: "2:sample"}},
})}), ["episode.show-1"])
const plain = await api.pack(rows, "")
const decoded = await api.unpack(plain, "")
assert.deepEqual(decoded.rows.map(({name,raw}) => ({name,raw})), rows)
assert.equal(decoded.rows[1].size, Buffer.byteLength(rows[1].raw))
await assert.rejects(api.pack([], ""), /没有选择/)
await assert.rejects(api.pack([...rows, rows[1]], ""), /重名/)
await assert.rejects(api.pack(rows, "short"), /10/)
const locked = await api.pack(rows, "fixture password")
assert(!locked.includes("左眼") && !locked.includes("continuation"))
assert.equal((await api.unpack(locked, "fixture password")).rows[1].raw, rows[1].raw)
await assert.rejects(api.unpack(locked, "incorrect password"), /口令/)
for (const mutate of [
	file => file.entries[1].raw += " ",
	file => file.entries[1].size++,
	file => file.entries.push(file.entries[0]),
	file => file.version++,
]) {
	const changed = JSON.parse(plain)
	mutate(changed)
	await assert.rejects(api.unpack(JSON.stringify(changed), ""))
}
console.log("PASS backup manifests, size, encryption, wrong password, damaged and duplicate entries")

const step = {name: "chat.json", label: "聊天", before: "", after: rows[0].raw, note: "新增"}
const job = {created: Date.now(), steps: [step], cursor: 0, pending: true, phase: "apply"}
assert(api.readableJournal(job))
assert(api.readableJournal({...job, cursor: 1, phase: "done", pending: false}))
for (const bad of [{phase:"undo"}, {cursor: -1}, {phase: "done"}, {cursor: 1},
	{steps: [step, step]}, {steps: [{...step, name: "credentials"}]}, {steps: []}]) {
	assert(!api.readableJournal({...job, ...bad}))
}
await api.withTransfer(async () => {
	await assert.rejects(api.withTransfer(async () => assert.fail("overlap")), /收尾/)
})
await api.withTransfer(async () => {})
console.log("PASS recovery cursor, duplicate steps, reentry and lock release")

const beforeWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
try {
	let output = "", abandoned = "", deliver = true
	const android = {
		append(offset, part) {
			assert.equal(output.length, offset)
			assert(!/[\uD800-\uDBFF]$/.test(part))
			output += part
			return true
		},
		choose(id, saving) {
			if (deliver) queueMicrotask(() => {
				window.__noriTransferDone?.({id: "stale", error: "obsolete"})
				window.__noriTransferDone?.({id, error: "", length: saving ? 0 : output.length})
			})
			return true
		},
		chunk: offset => output.slice(offset, offset + 65536),
		abandon(id) { abandoned = id },
		clear() {},
	}
	Object.defineProperty(globalThis, "window", {configurable: true, value: {NoriTransfer: android}})
	const large = "a".repeat(98303) + "🌙" + "选区".repeat(45000)
	await api.chooseDocument(large)
	assert.equal(output, large)
	assert.equal(await api.chooseDocument(), large)
	deliver = false
	abandoned = ""
	const controller = new AbortController()
	const pending = api.chooseDocument(undefined, controller.signal)
	controller.abort()
	await assert.rejects(pending, /取消/)
	assert(abandoned && !window.__noriTransferDone)
	console.log("PASS picker cancellation, stale replies and Unicode chunk boundaries")
} finally {
	if (beforeWindow) Object.defineProperty(globalThis, "window", beforeWindow)
	else delete globalThis.window
}

// Fake native bridge only. No credential, HTTP, screen capture or device dependency.
import assert from "node:assert/strict"
import {createRequire} from "node:module"
import path from "node:path"
const {build} = createRequire(import.meta.resolve("vite"))("esbuild")
const bundle = await build({
	stdin: {resolveDir: path.join(import.meta.dirname, ".."), contents: [
		'export * from "./src/services/usage"',
		'export * from "./src/services/look"',
	].join("\n")},
	bundle: true, write: false, platform: "node", format: "esm",
})
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"))
const entry = {kind: "radio", plan: "fixture", started: 100, input: 1000, output: 100, cached: 200, state: "done"}
const rates = [
	{from: 200, plan: "fixture", currency: "USD", input: 1, output: 2},
	{from: 1, plan: "fixture", currency: "CNY", input: 10, output: 30, cache: 5},
]
assert.deepEqual(api.price(entry, rates), {currency: "CNY", cost: .012})
assert.deepEqual(api.price({...entry, started: 200}, rates), {currency: "USD", cost: .0012})
for (const missing of [{state:"cancelled"}, {state:"failed"}, {kind:"feed"}, {cached:undefined}, {output:undefined}, {plan:"other"}]) {
	assert.equal(api.price({...entry,...missing}, rates), undefined)
}
const oneSite = "1".repeat(20), otherSite = "2".repeat(20)
const split = [{...rates[0], site:oneSite, from:100, cache:1}, {...rates[1], site:otherSite}, ...rates]
assert.equal(api.price({...entry,site:oneSite},split).cost, .0012)
assert.equal(api.price({...entry,site:otherSite},split).cost, .012)
assert.equal(api.price({...entry,site:oneSite,started:99},split), undefined)
assert.equal(api.price({...entry,site:otherSite},rates), undefined)
assert.equal(api.price(entry,split).cost, .012)
console.log("PASS site-specific prices never fall back to another origin or a legacy price")
const speech = {...entry, kind: "speech", seconds: 2, chars: 100}
const speechRates = [{...rates[1], characters: 1, seconds: .02}]
assert.equal(api.price(speech, speechRates).cost, .04)
assert.equal(api.price({...speech, seconds: undefined}, speechRates).cost, .1)
console.log("PASS price effective dates, currencies, cached input, speech units and unknown usage")

const initial = ["window","localStorage","document"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
const store = new Map(), labels = [], calls = []
let reminders = 0, count = 0, cancelled, pending
const response = requestId => window.__noriChatRes?.(JSON.stringify({requestId, ok: true, content: "只看选区"}))
const service = {
	labelRequest: (...args) => labels.push(args),
	monthCount: () => count,
	readUsage(since, before) {
		assert.equal(since, 1)
		return JSON.stringify({incomplete: false, rows: before ? [{id:1}] : Array.from({length:300},(_,i) => ({id:301-i}))})
	},
	readTaskUsage: task => JSON.stringify({rows: [{id: 42, task}], incomplete: true}),
	chatRequest(id, url, key, model, body) {
		calls.push(JSON.parse(body))
		queueMicrotask(() => response(id))
	},
	chatRequestForLook(id, url, key, model, body, thinking, lease) {
		assert.equal(lease, "grant-a")
		calls.push(JSON.parse(body))
		pending = id
	},
	chatRequestStop(id) { cancelled = id },
}
try {
	const install = (name, value) => Object.defineProperty(globalThis, name, {configurable: true, value})
	install("window", {NoriChat: service, dispatchEvent(e) { if (e.type === "nori-usage-limit") reminders++ }})
	install("localStorage", {getItem: key => store.get(key) ?? null, setItem: (key,v) => store.set(key,v)})
	install("document", {hidden:false})
	assert.equal(api.readLedger(1).attempts.length, 301)
	assert.deepEqual(api.readLedger(0, "task-a"), {attempts:[{id:42, task:"task-a"}], incomplete:true})
	api.saveLimits({limit: 2, pause: true, rates})
	count = 2
	assert.throws(() => api.labelRequest({kind:"diary",automatic:true}, false), /自动任务暂停/)
	assert.equal(labels.length, 0)
	api.labelRequest({kind:"chat",task:"manual"}, false)
	api.labelRequest({kind:"chat",task:"manual"}, true)
	assert.deepEqual(labels, [["chat","manual"], ["vision","manual"]])
	assert.equal(reminders, 3)
	console.log("PASS pagination, task filter, monthly reminders and pause only for automatic requests")

	const selected = {naturalWidth:100, naturalHeight:100}
	const drawn = []
	const canvas = {getContext: () => ({drawImage: (...args) => drawn.push(args), fillRect: (...args) => drawn.push(args)})}
	api.drawSelection(selected, {x:.25,y:0,width:.5,height:1}, [{x:.25,y:0,width:.1,height:.1}], canvas)
	assert.equal(canvas.width, 50)
	assert.equal(canvas.height, 100)
	assert.equal(drawn[0][1], -25)
	assert.deepEqual(drawn[1], [-1,-1,13,13])
	assert.equal(api.difference(new Uint8Array(4), Uint8Array.of(0,18,19,255)), 50)
	await assert.rejects(api.readSelection(canvas), /手动粘贴/)
	window.TextDetector = class {async detect() { return [{rawValue:" 文字 "}, {rawValue:"第二行"}] }}
	assert.equal(await api.readSelection(canvas), "文字\n第二行")
	assert.equal(calls.length, 0)
	const config = {baseUrl:"https://fixture.invalid",apiKey:"fixture",model:"fixture"}
	const signal = new AbortController().signal
	await assert.rejects(api.inspect(config, "框选", "preview", signal, () => false, "expired"), /授权/)
	assert.equal(calls.length, 0)
	assert.equal(await api.inspect(config, "测试内容", "", signal, () => true), "只看选区")
	assert(!JSON.stringify(calls[0]).includes("image_url"))
	const stopping = new AbortController()
	const task = api.inspect(config, "画面", "preview", stopping.signal, () => true, "grant-a")
	await new Promise(resolve => setImmediate(resolve))
	assert(pending)
	assert.equal(calls[1].at(-1).content.at(-1).image_url.url, "preview")
	stopping.abort()
	await assert.rejects(task, /已停止/)
	assert.equal(cancelled, pending)
	response(pending)
	const previous = Array.from({length: 4}, (_, i) => ({
		question: "问题" + i + "x".repeat(300), answer: "回答" + i + "x".repeat(520),
	}))
	const glance = api.inspect(config, "", "one-frame", signal, () => true, "grant-a", previous)
	await new Promise(resolve => setImmediate(resolve))
	const payload = calls[2]
	assert.equal(payload.length, 6)
	assert.match(payload[1].content, /^问题2/)
	assert.equal(payload[1].content.length, 240)
	assert.equal(payload[4].content.length, 360)
	assert.match(payload[5].content[0].text, /第一反应/)
	assert.equal(payload[5].content[1].image_url.url, "one-frame")
	assert.equal(JSON.stringify(payload).match(/one-frame/g).length, 1)
	response(pending)
	await glance
	assert.equal(labels.at(-1)[0], "vision")
	console.log("PASS free-form bubble prompt, two short text turns, one image and vision billing")
	delete service.chatRequestForLook
	await assert.rejects(api.inspect(config, "已失效", "preview", signal, () => true, "grant-a"), /核验/)
	assert.equal(calls.length, 3)
	console.log("PASS crop, masks, optional text detection, rechecking grants and stopping queued analysis")
} finally {
	for (const [name, descriptor] of initial) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor)
		else delete globalThis[name]
	}
}

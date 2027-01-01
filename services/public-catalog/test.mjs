import test from "node:test"
import assert from "node:assert/strict"
import {once} from "node:events"
import {mkdtemp, writeFile, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {publish} from "./publish.mjs"
import {createDirectory} from "./server.mjs"
import {publicSources} from "./sources.mjs"

async function serve(t, server) {
	server.listen(0, "127.0.0.1")
	await once(server, "listening")
	t.after(() => new Promise(resolve => server.close(resolve)))
	return (route, options) => fetch("http://127.0.0.1:" + server.address().port + "/v1/" + route, options)
}

test("immutable files, conditional requests, range and withdrawal", async t => {
	const root = await mkdtemp(join(tmpdir(), "nori-public-"))
	t.after(() => rm(root, {force: true, recursive: true}))
	const source = join(root, "catalog.json")
	const out = join(root, "public")
	await writeFile(join(root, "sample.bin"), "0123456789")
	const row = {id: "test", kind: "model", version: "1", status: "available", minVersionCode: 10,
		license: "test fixture", redistributable: true, file: "sample.bin"}
	async function prepare(fields) {
		await writeFile(source, JSON.stringify({items: [{...row, ...fields}]}))
		return publish(source, out)
	}
	for (const bad of [{kind: "voice"}, {kind: "persona"}, {redistributable: false}, {dependencies: ["test"]}, {license: ""}]) {
		await assert.rejects(prepare(bad))
	}
	const {items: [item]} = await prepare({})
	const get = await serve(t, createDirectory(out))
	const result = await get("catalog")
	const tag = result.headers.get("etag")
	assert.deepEqual((await result.json()).items[0], item)
	assert.equal(item.file, undefined)
	assert.equal((await get("catalog", {headers: {"If-None-Match": tag}})).status, 304)
	const url = "files/test/1/" + item.sha256
	const info = await get(url, {method: "HEAD"})
	assert.equal(info.headers.get("content-length"), "10")
	const part = await get(url, {headers: {range: "bytes=4-", "if-range": info.headers.get("etag")}})
	assert.equal(part.status, 206)
	assert.equal(part.headers.get("content-range"), "bytes 4-9/10")
	assert.equal(await part.text(), "456789")
	assert.equal((await get(url, {headers: {range: "bytes=20-"}})).status, 416)
	assert.equal((await get(url, {headers: {range: "bytes=1-2", "if-range": '"old"'}})).status, 200)
	await prepare({status: "withdrawn"})
	assert.equal((await get(url)).status, 404)
	assert.equal((await get("feed")).status, 403)
	assert.equal((await get("catalog", {method: "POST"})).status, 405)
	assert.equal((await get("catalog", {headers: {cookie: "test=1"}})).status, 400)
})

test("public feed projects metadata, paginates, respects upstream cache and 429", async t => {
	let requests = 0, time = Date.UTC(2026, 0, 1)
	const feeds = publicSources({now: () => time, request: async url => {
		requests++
		assert.equal(url, "https://www.v2ex.com/api/topics/latest.json")
		if (requests > 1) return new Response("", {status: 429, headers: {"retry-after": "120"}})
		const rows = [1, 2].map(id => ({id, title: "title", created: 1704067200 + id, content: "<b>hello</b>", member: "private"}))
		return Response.json(rows, {headers: {"cache-control": "max-age=20"}})
	}})
	const get = await serve(t, createDirectory(".", ["v2ex"], feeds))
	assert.equal((await get("feed?source=godot")).status, 403)
	assert.equal((await get("feed?url=elsewhere")).status, 400)
	const response = await (await get("feed?count=1")).json()
	assert.equal(response.next, "1")
	assert.equal(response.items[0].id, "2")
	assert.equal(response.items[0].summary, "hello")
	assert.equal(response.items[0].member, undefined)
	assert.equal((await (await get("feed?cursor=1")).json()).items[0].id, "1")
	assert.equal(requests, 1)
	time += 21000
	assert.equal((await (await get("feed")).json()).stale, true)
	assert.equal((await (await get("feed")).json()).sources[0].retryAfter, 120)
	assert.equal(requests, 2)
})

test("discussion only returns replies matching the requested topic", async t => {
	const feeds = publicSources({request: async url => Response.json(url.includes("/topics/") ?
		[{id: 42, title: "hello", created: 1704067200}] :
		[42, 43].map(topic_id => ({id: topic_id, topic_id, content: "ok", created: 1704067200})))})
	const get = await serve(t, createDirectory(".", ["v2ex"], feeds))
	const response = await (await get("threads/v2ex/42")).json()
	assert.deepEqual(response.items.map(row => row.topicId), ["42"])
	assert.equal((await get("threads/v2ex/43")).status, 403)
})

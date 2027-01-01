import assert from "node:assert/strict"
import {readdirSync} from "node:fs"
import {mkdtemp, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import path from "node:path"
import {pathToFileURL} from "node:url"

const root = path.resolve(import.meta.dirname, "..")
const deps = path.join(root, "node_modules/.pnpm")
const esbuild = readdirSync(deps).find(item => item.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(deps, esbuild, "node_modules/esbuild/lib/main.js")))
const prior = globalThis.window
const temp = await mkdtemp(path.join(tmpdir(), "nori-resources-"))
try {
	const outfile = path.join(temp, "resources.mjs")
	const contents = 'export * from "./src/services/resources"; export * from "./src/services/serviceEndpoint"'
	await build({stdin: {contents, resolveDir: root}, outfile, bundle: true, platform: "node", format: "esm"})
	const {serviceEndpoint, resourceAction, canInstall, studyScene} = await import(pathToFileURL(outfile))
	assert.equal(serviceEndpoint(""), "https://api.deepseek.com")
	assert.equal(serviceEndpoint(" example.test:8443/v1/chat/completions/ "), "https://example.test:8443/v1")
	assert.equal(serviceEndpoint("HTTPS://[::1]:443/"), "https://[::1]:443")
	for (const url of ["http://old.test", "https://a@b", "https://x.test:0", "host?", "host#here", "bad host",
		"host/../v1", "host/%2E./v1", "host/%2fv1", "host:65536/v1", "ftp://invalid", "host/%zz"]) {
		assert.equal(serviceEndpoint(url), undefined)
	}
	console.log("PASS HTTPS endpoint and legacy configuration")
	const base = {id: "base", status: "available", kind: "model", sha256: "1".repeat(64)}
	const item = {id: "next", dependencies: ["base"], status: "available", minVersionCode: 10, sha256: "2".repeat(64)}
	const catalog = {client: 10, items: [base, item], installed: [{...base}]}
	assert.equal(canInstall(catalog, item), "")
	assert.match(canInstall({...catalog, client: 9}, item), /应用/)
	assert.match(canInstall({...catalog, installed: [{...base, sha256: "0"}]}, item), /base/)
	assert.match(canInstall(catalog, {...item, status: "withdrawn"}), /撤回/)
	assert.match(canInstall(catalog, {...item, status: "import"}), /导入/)
	console.log("PASS version, withdrawal, import and dependency digest gates")
	let args, cancelled
	globalThis.window = {NoriResources: {
		request(...fields) { args = fields; return true },
		cancel(token) { cancelled = token },
		sceneVersion: () => item.sha256,
	}}
	assert.equal(studyScene(), "/scene-local/study.webp?v=" + item.sha256)
	window.NoriResources.sceneVersion = () => "https://invalid.test"
	assert.equal(studyScene(), undefined)
	const signal = new AbortController()
	const task = resourceAction("install", signal.signal, item, 1)
	assert.deepEqual(args.slice(1), ["install", "next", 1, item.sha256])
	await assert.rejects(resourceAction("status", signal.signal), /进行/)
	window.__noriResourceResult(JSON.stringify({token: "other", ok: false}))
	window.__noriResourceResult(JSON.stringify({token: args[0], ok: true, snapshot: catalog}))
	assert.deepEqual(await task, catalog)
	const second = resourceAction("refresh", signal.signal)
	signal.abort()
	assert.equal(cancelled, args[0])
	window.__noriResourceResult(JSON.stringify({token: cancelled, ok: false, error: "已取消"}))
	await assert.rejects(second, /取消/)
	assert.equal(window.__noriResourceResult, undefined)
	console.log("PASS native callback ownership, cancellation and offline scene fallback")
} finally {
	if (prior === undefined) delete globalThis.window
	else globalThis.window = prior
	await rm(temp, {recursive: true, force: true})
}

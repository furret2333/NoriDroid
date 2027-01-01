// Exercise the production model selectors and renderer adapter with a synthetic Live2D library.
import {requireEdgeBinary} from "../scripts/testing/edge-path.mjs"
import {spawn} from "node:child_process"
import {mkdtempSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join, resolve} from "node:path"
import {createServer} from "vite"

const EDGE = requireEdgeBinary()
const PORT = 9449
const WEB_PORT = 5199
const origin = `http://127.0.0.1:${WEB_PORT}`
const root = resolve(import.meta.dirname, "..")
const profile = mkdtempSync(join(tmpdir(), "nori-modelpick-"))
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
	"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=520,900", "about:blank"], {stdio: "ignore"})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let id = 0
const pending = new Map()
let ws
const send = (method, params = {}, sid) => {
	const m = ++id
	return new Promise((res, rej) => {
		const timer = setTimeout(() => { pending.delete(m); rej(new Error("超时 " + method)) }, 25000)
		pending.set(m, {res, rej, timer})
		ws.send(JSON.stringify({id: m, method, params, ...(sid ? {sessionId: sid} : {})}))
	})
}
const results = []
const check = (name, cond, detail = "") => {
	results.push({name, cond: !!cond})
	console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  ← ${detail}`}`)
}
async function wsUrl() {
	for (let i = 0; i < 40; i += 1) {
		try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl } catch { /* 未就绪 */ }
		await sleep(250)
	}
	throw new Error("Edge CDP 未就绪")
}

// Keep native storage page-local and seed the next page with exactly what was written.
const HOOK = `(() => {
	if (location.protocol !== "http:") return;
	localStorage.setItem("intro_seen_v1", "1");
	localStorage.setItem("storage_asked", "1");
	const seed = new URLSearchParams(location.search).get("seed");
	const files = {"settings.json": new TextDecoder().decode(Uint8Array.from(atob(seed), x => x.charCodeAt(0)))};
	window.NoriBridge = {
		listInstalled: () => JSON.stringify([{id: "Nori", entryBase: "Nori"}, {id: "ARGNori", entryBase: "ARGNori"}]),
	};
	window.NoriChat = {
		readFile: name => files[name] ?? "",
		writeFile: (name, value) => { files[name] = value; return "ok"; },
		isStorageReady: () => true,
		hasAllFilesAccess: () => true,
	};
	const realFetch = window.fetch.bind(window);
	window.fetch = (input, options) => {
		const url = new URL(input instanceof Request ? input.url : input, location.href);
		if (url.origin !== location.origin) return Promise.resolve(Response.json({list: [], data: []}));
		return realFetch(input, options);
	};
})();`;

// The adapter passes the same model directory and basename here as it does to Cubism.
const fakeLibrary = `
export async function load({resourcesPath, modelDir}) {
	const response = await fetch(resourcesPath + modelDir + "/" + modelDir + ".model3.json");
	if (!response.ok) throw new Error("Missing fixture manifest: " + response.url);
	document.body.appendChild(document.createElement("canvas"));
}
export const getAllMotionsInfo = async () => [];
export const playExpression = () => {};
export const playMotion = () => {};
export const reSetAngle = () => {};
export const setAngleXY = () => {};
export const setLipSync = () => {};
export const stop = () => {};
export const stopExpression = () => {};
`;
const fixture = {
	name: "model-persistence-fixture",
	enforce: "pre",
	resolveId(id) { if (id === "live2d-easy-control") return "\0model-persistence-library" },
	load(id) { if (id === "\0model-persistence-library") return fakeLibrary },
	configureServer(server) {
		server.middlewares.use((req, res, next) => {
			if (!/^\/live2d\/(Nori|ARGNori)\/(?:\1\/)?\1\.model3\.json$/.test(req.url ?? "")) return next()
			res.setHeader("content-type", "application/json")
			res.end(JSON.stringify({FileReferences: {Motions: {}, Expressions: []}}))
		})
	},
}
const waitFor = async (ready) => {
	const deadline = Date.now() + 8000
	while (Date.now() < deadline) {
		if (await ready()) return
		await sleep(75)
	}
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64")

let server
try {
	server = await createServer({
		root, optimizeDeps: {exclude: ["live2d-easy-control"]},
		server: {host: "127.0.0.1", port: WEB_PORT, strictPort: true}, plugins: [fixture],
	})
	await server.listen()
	ws = new WebSocket(await wsUrl())
	await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
	/* 记下每次"取模型文件"的请求 URL —— 用来证明**真的去加载了哪只**（而不是只改了高亮） */
	let modelReqs = []
	ws.onmessage = (ev) => {
		const m = JSON.parse(ev.data)
		const request = pending.get(m.id)
		if (request) {
			clearTimeout(request.timer)
			pending.delete(m.id)
			if (m.error) request.rej(new Error(JSON.stringify(m.error)))
			else request.res(m.result)
			return
		}
		if (m.method === "Network.requestWillBeSent") {
			const u = String(m.params?.request?.url || "")
			if (u.startsWith(origin + "/live2d/") && u.endsWith(".model3.json")) modelReqs.push(u)
		}
	}
	const {targetId} = await send("Target.createTarget", {url: "about:blank"})
	const {sessionId} = await send("Target.attachToTarget", {targetId, flatten: true})
	await send("Runtime.enable", {}, sessionId)
	await send("Page.enable", {}, sessionId)
	await send("Network.enable", {}, sessionId)
	await send("Page.addScriptToEvaluateOnNewDocument", {source: HOOK}, sessionId)
	const evalJs = async (expr) => {
		const r = await send("Runtime.evaluate", {expression: expr, returnByValue: true, awaitPromise: true}, sessionId)
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
		return r.result.value
	}
	const navigate = async (page, settings, modelId) => {
		modelReqs = []
		await send("Page.navigate", {url: `${origin}/${page}?seed=${encodeURIComponent(b64(settings))}`}, sessionId)
		await waitFor(() => loadedIds().includes(modelId))
		// The network event can precede Vue mounting the new page's model tag.
		if (page === "index.html") await waitFor(async () => {
			const name = await currentName()
			return name !== "" && name !== "—"
		})
	}
	const currentName = () => evalJs(`(document.querySelector(".tag > span:first-child")?.textContent || "").trim()`)
	const savedSettings = () => evalJs(`JSON.parse(window.NoriChat.readFile("settings.json") || "{}")`)
	const loadedIds = () => [...new Set(modelReqs.map(url => new URL(url).pathname.split("/")[2]))]

	/* ---------- 场景 A：首启没有保存值 → 用已装列表第一个（有意默认） ---------- */
	await navigate("index.html", {apiKey: "sk-probe", baseUrl: "https://api.probe.test", model: "m", backgroundMode: "off"}, "Nori")
	const aName = await currentName()
	check("① 首启无保存值 → 用已装列表第一个 (Nori)", aName === "Nori", `tag=${JSON.stringify(aName)}`)
	check("① 且真的去加载的是 Nori", loadedIds().includes("Nori"), JSON.stringify({reqs: modelReqs.slice(0, 4), loaded: loadedIds()}))

	/* ---------- 场景 B：点另一只 → 必须落盘 ---------- */
	await evalJs(`(() => {
		const b = [...document.querySelectorAll(".fab")].find(x => /模型/.test(x.textContent));
		if (b) b.click();
		return !!b;
	})()`)
	await waitFor(() => evalJs('document.querySelectorAll(".mc").length === 2'))
	const cards = await evalJs(`[...document.querySelectorAll(".mc")].map(c => c.querySelector(".mname")?.textContent?.trim())`)
	check("②-0 模型面板列出两只", Array.isArray(cards) && cards.includes("ARGNori") && cards.includes("Nori"), JSON.stringify(cards))
	await evalJs(`(() => { const c = [...document.querySelectorAll(".mc")].find(x => /ARGNori/.test(x.textContent)); if (c) c.click(); return !!c })()`)
	await waitFor(() => loadedIds().includes("ARGNori"))
	const saved1 = await savedSettings()
	check("② 点 ARGNori 后 settings.json 里有 live2dModel=ARGNori", saved1.live2dModel === "ARGNori", JSON.stringify(saved1.live2dModel))
	const bName = await currentName()
	check("② 且画面上确实切到了 ARGNori", bName === "ARGNori", `tag=${JSON.stringify(bName)}`)
	check("② 且真的去加载了 ARGNori", loadedIds().includes("ARGNori"), JSON.stringify(loadedIds()))

	/* ---------- 场景 C："重启"（把刚写下的设置当种子重开）→ 仍是 ARGNori ---------- */
	await navigate("index.html", saved1, "ARGNori")
	const cName = await currentName()
	check("③ 重开后仍是 ARGNori（记住了上次选的）", cName === "ARGNori", `tag=${JSON.stringify(cName)}`)
	check("③ 重开后真的去加载的是 ARGNori（不是只改了显示）", loadedIds().includes("ARGNori"), JSON.stringify({reqs: modelReqs.slice(0, 4), loaded: loadedIds()}))

	/* ---------- 场景 D：保存的模型已不在已装列表里 → 回落第一只，不许卡死 ---------- */
	await navigate("index.html", {...saved1, live2dModel: "GhostModel"}, "Nori")
	const dName = await currentName()
	check("④ 保存的模型不存在 → 回落已装列表第一个 (Nori)", dName === "Nori", `tag=${JSON.stringify(dName)}`)
	check("④ 且没有去加载那个不存在的模型", loadedIds().length === 1 && loadedIds()[0] === "Nori", JSON.stringify(loadedIds()))

	/* ---------- 场景 E：悬浮窗要跟主 App 显示**同一只** ---------- */
	await navigate("float.html", saved1, "ARGNori")
	check("⑤ 悬浮窗也按主 App 保存的模型加载 (ARGNori)", loadedIds().includes("ARGNori"),
		JSON.stringify({reqs: modelReqs.slice(0, 4), loaded: loadedIds()}))
} catch (e) {
	check("执行过程未抛异常", false, String(e?.message ?? e))
} finally {
	const passed = results.filter(r => r.cond).length
	console.log(`\n${passed}/${results.length} passed`)
	if (passed !== results.length) process.exitCode = 1
	for (const {timer} of pending.values()) clearTimeout(timer)
	try { ws?.close() } catch { /* 忽略 */ }
	edge.kill()
	await server?.close()
	await sleep(300)
	try { rmSync(profile, {recursive: true, force: true}) } catch { /* 忽略 */ }
}

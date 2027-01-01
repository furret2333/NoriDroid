// 未安装模型在选择页与资源中心均可直接下载。使用模拟桥，不请求真实资源。
import {requireEdgeBinary} from "../scripts/testing/edge-path.mjs"
import {createCdpReplies} from "../scripts/testing/cdp-replies.mjs"
import {spawn} from "node:child_process"
import {mkdtempSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"

const EDGE = requireEdgeBinary()
const PORT = 9470
const profile = mkdtempSync(join(tmpdir(), "nori-modelgate-"))
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
	"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=520,900", "about:blank"], {stdio: "ignore"})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let id = 0
const replies = createCdpReplies(30000)
let ws
const send = (method, params = {}, sid) => {
	const m = ++id
	ws.send(JSON.stringify({id: m, method, params, ...(sid ? {sessionId: sid} : {})}))
	return replies.wait(m, method)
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
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")

/* 假桥:
   - NoriBridge.listInstalled 保持 harness 的"只装了 ARGNori" ⇒ 面板里的 Nori 是**没装的那只**(点它=下载)
   - NoriBridge.download 换成计数版: 记下调用时 __noriModelRes 是否已挂(证明走的是 ensureModel 的真实路径),
     并且**挂着不回包**（由探针稍后手动放行）—— 这样"下载中"这个状态是确定可观测的, 不靠抢时间窗
*/
const FAKE = `(() => {
	window.__dlCalls = [];
	const nb = window.NoriBridge;
	if (!nb) return "no-NoriBridge";
	nb.download = function (modelId) {
		window.__dlCalls.push({id: modelId, hadRes: typeof window.__noriModelRes === "function"});
		/* 不回包: 等探针调 window.__noriModelRes 放行（真机上是原生下载器几秒~几十秒后回调） */
	};
	return "ok";
})()`

try {
	ws = new WebSocket(await wsUrl())
	await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
	ws.onmessage = (ev) => {
		const m = JSON.parse(ev.data)
		replies.receive(m)
	}
	const {targetId} = await send("Target.createTarget", {url: "about:blank"})
	const {sessionId} = await send("Target.attachToTarget", {targetId, flatten: true})
	await send("Runtime.enable", {}, sessionId)
	await send("Page.enable", {}, sessionId)
	const evalJs = async (expr) => {
		const r = await send("Runtime.evaluate", {expression: expr, returnByValue: true, awaitPromise: true}, sessionId)
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
		return r.result.value
	}
	/* 故意不填 apiKey: 免得开机 refreshModels 失败的错误条把 topbar 的"下载…"占掉（v-if error / v-else-if loading） */
	const seed = {baseUrl: "https://api.probe.test", model: "m", live2dModel: "ARGNori"}

	/** 开页 + 跳过引导 + 装假桥（每次"重启"都走一遍） */
	const boot = async () => {
		await send("Page.navigate", {url: `http://127.0.0.1:8123/assets/web/index.html?seed=${b64(seed)}`}, sessionId)
		await sleep(4300)
		await evalJs(`localStorage.setItem("intro_seen_v1","1"); localStorage.setItem("storage_asked","1")`)
		await evalJs(`document.querySelector(".intro-mask")?.remove()`)
		return evalJs(FAKE)
	}
	/** dock「模型」→ 模型面板（返回卡片名字数组） */
	const openModelPanel = async () => {
		await evalJs(`[...document.querySelectorAll(".fab")].find(x => /模型/.test(x.textContent))?.click()`)
		await sleep(1000)
		return evalJs(`[...document.querySelectorAll(".mc")].map(c => c.querySelector(".mname")?.textContent?.trim())`)
	}
	/** 点**没装的那只** Nori 卡片（= 触发下载入口） */
	const clickNoriCard = () => evalJs(`(() => {
		const c = [...document.querySelectorAll(".mc")].find(x => x.querySelector(".mname")?.textContent?.trim() === "Nori")
		if (!c) return "没找到 Nori 卡片"
		c.click(); c.click(); return "clicked"
	})()`)
	const fakeSetup = await boot()
	check("⓪ 假桥就位（可计数 NoriBridge.download）", fakeSetup === "ok", String(fakeSetup))
	const cards = await openModelPanel()
	check("①-1 模型面板列出可下载的模型（ARGNori / Nori）", Array.isArray(cards) && cards.includes("ARGNori") && cards.includes("Nori"), JSON.stringify(cards))
	const clicked = await clickNoriCard()
	check("①-2 点「下载模型」（未安装的 Nori 卡片）能点", clicked === "clicked", String(clicked))
	await sleep(500)
	const during = await evalJs(`(() => ({calls: (window.__dlCalls || []).length,
		loading: (document.querySelector(".loading")?.textContent || "").trim(),
		gateOpen: !!document.querySelector(".gate-mask, .gate-input")}))()`)
	check("③-1 快速连点后只下载一次（假桥被调用 1 次）", during.calls === 1, JSON.stringify(during))
	const dl = await evalJs(`window.__dlCalls || []`)
	check("③-2 下载的是没装的那只（参数 = Nori）", dl[0]?.id === "Nori", JSON.stringify(dl))
	check("③-3 走的是真的下载路径（调用时 __noriModelRes 已挂）", dl[0]?.hadRes === true, JSON.stringify(dl))
	check("③-4 进度/状态照旧（topbar 显示「下载 Nori…」）", /下载/.test(during.loading), JSON.stringify(during))
	check("③-5 下载过程无答题弹窗", during.gateOpen === false, JSON.stringify(during))
	// 放行假桥（等价于原生下载器回包）—— 放行前 __noriModelRes 必须还在（证明 ensureModel 真的在等它）
	const released = await evalJs(`(() => {
		const f = window.__noriModelRes
		if (typeof f !== "function") return "no-pending-res"
		f(JSON.stringify({ok: true, entryBase: "Nori"}))
		return "released"
	})()`)
	check("③-6 放行原生回调（此时确实有在等的 __noriModelRes）", released === "released", String(released))
	await sleep(2000)
	const after = await evalJs(`(() => {
		const s = (() => { try { return JSON.parse(window.NoriChat.readFile("settings.json") || "{}") } catch { return {} } })()
		return {calls: (window.__dlCalls || []).length, saved: s.live2dModel || "", gateOpen: !!document.querySelector(".gate-mask, .gate-input")}
	})()`)
	check("③-7 下载结束后仍只调用一次（没有被重复触发）", after.calls === 1, JSON.stringify(after))
	check("③-8 选择已落盘（live2dModel=Nori）", after.saved === "Nori", JSON.stringify(after))

	// 资源中心有独立的安装入口，验证安装请求同时携带选中资源的摘要。
	await evalJs(`(() => {
		const item = {id:"sample", kind:"model", version:"1", status:"available", dependencies:[],
			minVersionCode:1, license:"test", sha256:"a".repeat(64)}
		const snapshot = {client:10, origins:["https://example.invalid"], items:[item], installed:[]}
		window.__installs = []
		window.NoriResources = {
			request(token, action, id, mirror, digest) {
				if (action === "install") {
					window.__installs.push({id,digest})
					snapshot.installed.push(item)
				}
				queueMicrotask(() => window.__noriResourceResult(JSON.stringify({token,ok:true,snapshot})))
				return true
			}
		}
		document.querySelectorAll(".fab").forEach(x => {if (/设置/.test(x.textContent)) x.click()})
	})()`)
	await sleep(700)
	await evalJs(`[...document.querySelectorAll(".shortcuts button")].find(x => x.textContent === "资源")?.click()`)
	await sleep(300)
	check("打开资源中心不会自动安装", await evalJs(`window.__installs.length === 0`))
	await evalJs(`document.querySelector(".resources article button")?.click()`)
	await sleep(300)
	const installs = await evalJs(`window.__installs`)
	check("资源中心一次点击即安装所选模型并绑定摘要", installs.length === 1 &&
		installs[0].id === "sample" && installs[0].digest === "a".repeat(64), JSON.stringify(installs))
	check("资源中心显示安装结果且无答题弹窗", await evalJs(`!document.querySelector(".gate-mask") &&
		document.querySelector(".resources article button")?.textContent === "重新安装"`))
} catch (e) {
	check("执行过程未抛异常", false, String(e?.message ?? e))
} finally {
	const passed = results.filter(r => r.cond).length
	console.log(`\n${passed}/${results.length} passed`)
	if (passed !== results.length) process.exitCode = 1
	replies.clear()
	try { ws?.close() } catch { /* 忽略 */ }
	edge.kill()
	await sleep(300)
	try { rmSync(profile, {recursive: true, force: true}) } catch { /* 忽略 */ }
}

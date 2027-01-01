// 官方人设直接下载、落盘和聊天生效。错误页或无效人设不能覆盖本机数据。
import {requireEdgeBinary} from "../scripts/testing/edge-path.mjs"
import {createCdpReplies} from "../scripts/testing/cdp-replies.mjs"
import {spawn} from "node:child_process"
import {mkdtempSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"

const EDGE = requireEdgeBinary()
const PORT = 9471
const profile = mkdtempSync(join(tmpdir(), "nori-persona-dl-"))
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

/* 下载源回给页面的"人设": 带一个只可能出现在这份文本里的标记, 且过得了 services/chat 的三道校验
   （非空、≤200KB、"像 Nori 的人设"）。 */
const MARK = "测试标记-OFFICIAL-PERSONA-OK"
const GOOD_PERSONA = `# Nori System Prompt（探针临时版）\n${MARK}\n你是 Nori, 只在探针里存在。\n` + "陪用户玩。\n".repeat(40)
/** 错误页（第⑦组之一）: 源站 502/CF 那种 HTML —— 必须先被字符串判断拦下 */
const HTML_ERROR = "<!DOCTYPE html><html><head><title>502</title></head><body>bad gateway</body></html>"
/** 不像人设的文本（第⑦组之二）: 不空、不是 HTML, 但没有 "Nori" 这个词 */
const NOT_PERSONA = "这是一段普通的说明文字, 和角色没有关系。".repeat(20)

/**
 * 假桥:
 *   - window.fetch 只在请求 c8b197e2.pinme.dev 时被拦截（记一笔 + 回给定正文），其余照旧透传 ——
 *     记录实际下载次数：`window.__personaFetch` 就是真实请求次数
 *   - NoriChat.chat/chatStream 沿用 harness 的 readFile/writeFile, 只多记 payload（第⑤组要截真发出去的）
 */
const FAKE = (body) => `(() => {
	window.__personaFetch = [];
	const ORIG = window.fetch ? window.fetch.bind(window) : null;
	window.fetch = function (input, init) {
		const url = typeof input === "string" ? input : (input && input.url) || "";
		if (url.indexOf("c8b197e2.pinme.dev") >= 0) {
			window.__personaFetch.push(url);
			return Promise.resolve(new Response(${JSON.stringify(body)}, {status: 200, headers: {"content-type": "text/plain; charset=utf-8"}}));
		}
		return ORIG ? ORIG(input, init) : Promise.reject(new Error("no-fetch"));
	};
	window.__payloads = [];
	const nc = window.NoriChat || (window.NoriChat = {});
	const rec = function (p) { try { window.__payloads.push(JSON.parse(p)) } catch (e) { window.__payloads.push({__parseError: String(p).slice(0, 200)}) } };
	nc.chat = function (b, k, m, payload) {
		rec(payload);
		setTimeout(function () { try { window.__noriChatRes && window.__noriChatRes(JSON.stringify({ok: true, content: "嗯。"})) } catch (e) {} }, 20);
	};
	nc.chatStream = function (b, k, m, payload) {
		rec(payload);
		setTimeout(function () { try { window.__noriChatDelta && window.__noriChatDelta("嗯。") } catch (e) {} }, 20);
		setTimeout(function () { try { window.__noriChatDone && window.__noriChatDone(JSON.stringify({ok: true, content: "嗯。"})) } catch (e) {} }, 60);
	};
	nc.chatStop = function () {};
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
	const seed = {apiKey: "sk-llm", baseUrl: "https://api.probe.test", model: "m", ttsProvider: "cosyvoice", live2dModel: "ARGNori"}

	/** 开页 + 跳过引导 + 装假桥（每次"重启"都走一遍） */
	const boot = async (body) => {
		await send("Page.navigate", {url: `http://127.0.0.1:8123/assets/web/index.html?seed=${b64(seed)}`}, sessionId)
		await sleep(4300)
		await evalJs(`localStorage.setItem("intro_seen_v1","1"); localStorage.setItem("storage_asked","1")`)
		await evalJs(`document.querySelector(".intro-mask")?.remove()`)
		return evalJs(FAKE(body))
	}
	const openSettings = async () => {
		await evalJs(`[...document.querySelectorAll(".fab")].find(x => /设置/.test(x.textContent))?.click()`)
		await sleep(900)
	}
	const closeSheet = async () => {
		await evalJs(`document.querySelector(".sheet-head .x")?.click()`)
		await sleep(500)
	}
	/** 「人设文案」那一块 + 它正下方的「官方人设（下载）」那一块的现场 */
	const personaRows = () => evalJs(`(() => {
		const rows = [...document.querySelectorAll(".sheet .sheet-body .settings-row")]
		const i = rows.findIndex(r => /人设文案（提示词）/.test(r.textContent))
		if (i < 0) return {ok: false, rows: rows.length}
		const own = rows[i]
		const dl = rows[i + 1] || null
		const btn = dl ? [...dl.querySelectorAll("button")].find(b => /下载官方人设/.test(b.textContent)) : null
		return {ok: true, rows: rows.length, i: i,
			first: own.textContent.replace(/\\s+/g, " ").trim().slice(0, 40),
			dlText: dl ? dl.textContent.replace(/\\s+/g, " ").trim().slice(0, 80) : "",
			afterDl: rows[i + 2] ? rows[i + 2].textContent.replace(/\\s+/g, " ").trim().slice(0, 24) : "",
			hasBtn: !!btn, btnDisabled: btn ? !!btn.disabled : null,
			state: (() => { const h = own.querySelector(".hint"); return h ? h.textContent.trim() : "" })(),
			hints: dl ? [...dl.querySelectorAll(".hint")].map(h => h.textContent.trim()) : [],
			fetch: (window.__personaFetch || []).length,
			file: (() => { try { return String(window.NoriChat.readFile("persona.md")) } catch (e) { return "err:" + String(e) } })()}
	})()`)
	const clickDownload = () => evalJs(`(() => {
		const rows = [...document.querySelectorAll(".sheet .sheet-body .settings-row")]
		const dl = rows[rows.findIndex(r => /人设文案（提示词）/.test(r.textContent)) + 1]
		if (!dl) return "no-row"
		const b = [...dl.querySelectorAll("button")].find(x => /下载官方人设/.test(x.textContent))
		if (!b) return "no-btn"
		if (b.disabled) return "disabled"
		b.click(); return "clicked"
	})()`)
	/** 发一条消息 (与 probe-persona-import 同一套操作) */
	const sendMain = async (text) => {
		await evalJs(`(() => { if (document.querySelector(".chat-input textarea")) return "already";
			const fab = [...document.querySelectorAll(".fab")].find(x => /聊天|对话/.test(x.textContent)); fab && fab.click(); return "clicked" })()`)
		for (let i = 0; i < 12; i += 1) { if (await evalJs(`!!document.querySelector(".chat-input textarea")`)) break; await sleep(200) }
		await evalJs(`(() => { const inp = document.querySelector(".chat-input textarea");
			inp.value = ${JSON.stringify(text)}; inp.dispatchEvent(new Event("input", {bubbles: true})); return true })()`)
		await sleep(200)
		await evalJs(`(() => { const b = document.querySelector(".chat-input .send"); if (b && !b.disabled) { b.click(); return "SENT" } return "SKIP" })()`)
		await sleep(1800)
	}

	/* ================= ① 设置里那个下载入口（就排在「人设文案」下方） ================= */
	const fake1 = await boot(GOOD_PERSONA)
	check("⓪ 假桥就位（fetch 只在人设源被拦截 + payload 记录）", fake1 === "ok", String(fake1))
	await openSettings()
	const before = await personaRows()
	check("①-1 打开设置就找得到人设行与它下面的下载行", before.ok === true, JSON.stringify(before))
	check("①-2 **第一块还是「人设文案（提示词）」**（下载行没有把它挤走）",
		!!before.first && /人设文案（提示词）/.test(before.first), JSON.stringify(before.first))
	check("①-3 第二块就是「官方人设（下载）」+「下载官方人设」按钮可点",
		/官方人设/.test(before.dlText) && before.hasBtn === true && before.btnDisabled === false, JSON.stringify({dl: before.dlText, hasBtn: before.hasBtn, disabled: before.btnDisabled}))
	check("①-5 还没点按钮时 **fetch 一次都没发出去** + 状态行仍是「未设置人设」",
		before.fetch === 0 && /未设置人设/.test(before.state), JSON.stringify({fetch: before.fetch, state: before.state}))

	const clicked = await clickDownload()
	check("②-1 点得动「下载官方人设」", clicked === "clicked", String(clicked))
	await sleep(1200)
	const after = await personaRows()
	const gateGone = await evalJs(`!document.querySelector(".gate-mask, .gate-input")`)
	check("④-1 点击后没有答题弹窗", gateGone === true, String(gateGone))
	check("④-2 点击后直接请求官方人设一次", after.fetch === 1, `fetch=${after.fetch}`)
	check("④-3 下载到的文本真的落盘成 persona.md（含下载内容里的标记）",
		typeof after.file === "string" && after.file.includes(MARK), JSON.stringify(String(after.file).slice(0, 60)))
	check("④-4 状态行变成「当前：官方人设 · N 字」",
		/当前：官方人设/.test(after.state) && /\d+ 字/.test(after.state), JSON.stringify(after.state))
	check("④-5 下载行给出成功反馈（已下载并启用官方人设）",
		(after.hints || []).some(h => /已下载并启用官方人设/.test(h)), JSON.stringify(after.hints))

	/* ================= ⑤ 生效证明: 真发出去的 payload 第一条 system 就是它 ================= */
	await closeSheet()
	const from1 = await evalJs(`(window.__payloads || []).length`)
	await sendMain("你好呀")
	const payloads = await evalJs(`(window.__payloads || []).slice(${from1})`)
	const sys = (() => { const l = (payloads || [])[0]; return Array.isArray(l) ? l.filter(m => m.role === "system") : null })()
	check("⑤-1 发消息后有请求真的发出去了", (payloads || []).length > 0, `新 payload=${(payloads || []).length}`)
	check("⑤-2 **第一条 system 就是下载来的那份人设**（含标记）",
		!!sys && sys.length > 0 && String(sys[0].content).includes(MARK), sys ? JSON.stringify(String(sys[0].content).slice(0, 60)) : "无 system")

	/* ================= ⑦ 源站返回错误页 / 不像人设的内容 → 拒收、不写盘 ================= */
	await boot(HTML_ERROR)
	await openSettings()
	await clickDownload()
	await sleep(1200)
	const badHtml = await personaRows()
	check("⑦-1 源站给 HTML 错误页时**拒收并报错**（提示里说明是网页）",
		(badHtml.hints || []).some(h => /网页而不是人设文案/.test(h)), JSON.stringify(badHtml.hints))
	check("⑦-2 错误页**没有被写成人设**（persona.md 仍为空 + 状态行仍是「未设置人设」）",
		badHtml.file === "" && /未设置人设/.test(badHtml.state), JSON.stringify({file: String(badHtml.file).slice(0, 40), state: badHtml.state}))

	await boot(NOT_PERSONA)
	await openSettings()
	await clickDownload()
	await sleep(1200)
	const badText = await personaRows()
	check("⑦-3 内容不像人设（没有 Nori）时也**拒收并报错**",
		(badText.hints || []).some(h => /不像 Nori 的人设文案/.test(h)), JSON.stringify(badText.hints))
	check("⑦-4 同样**没有写盘**", badText.file === "" && /未设置人设/.test(badText.state), JSON.stringify({file: String(badText.file).slice(0, 40), state: badText.state}))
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

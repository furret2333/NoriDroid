// 一键克隆直接请求预设音色，审核通过后持久化。另验引导外链。
import {requireEdgeBinary} from "../scripts/testing/edge-path.mjs"
import {createCdpReplies} from "../scripts/testing/cdp-replies.mjs"
import {spawn} from "node:child_process"
import {mkdtempSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"

const EDGE = requireEdgeBinary()
const PORT = 9454
const STEAM = "https://store.steampowered.com/app/4996280/I_NORI/?beta=0"
const REPO = "https://github.com/furret2333/NoriDroid"
const profile = mkdtempSync(join(tmpdir(), "nori-gate-"))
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

/* 假桥: 记下克隆调用与审核查询, 并直接回"审核通过"; 另外记 openExternal */
const FAKE = `(() => {
	window.__cloneCalls = []; window.__queryCalls = []; window.__opened = [];
	const nc = window.NoriChat || (window.NoriChat = {});
	window.__fileCalls = 0;
	nc.pickVoiceFile = () => window.__noriVoicePickedRes(JSON.stringify({ok: true, name: "sample.wav", size: 1024}));
	nc.createCloneVoice = () => {
		window.__fileCalls++;
		window.__noriCloneCreateRes(JSON.stringify({ok: false, message: "模拟文件创建失败"}));
	};
	nc.createPresetCloneVoice = function (apiKey, model, prefix) {
		window.__cloneCalls.push([apiKey, model, prefix]);
		const n = window.__cloneCalls.length;
		const vid = n === 1 ? "nori-probe-voice" : "nori-probe-voice" + n;
		setTimeout(() => { try { window.__noriClonePresetRes && window.__noriClonePresetRes(JSON.stringify({ok: true, voice_id: vid})) } catch (e) {} }, 40);
	};
	nc.queryCloneVoice = function (apiKey, voiceId) {
		window.__queryCalls.push([apiKey, voiceId]);
		setTimeout(() => { try { window.__noriCloneQueryRes && window.__noriCloneQueryRes(JSON.stringify({ok: true, status: "OK", target_model: "cosyvoice-v3.5-flash"})) } catch (e) {} }, 40);
	};
	nc.openExternal = function (url) { window.__opened.push(url) };
	nc.chat = function (b, k, m, p) { setTimeout(() => { try { window.__noriChatRes && window.__noriChatRes(JSON.stringify({ok: true, content: "嗯。"})) } catch (e) {} }, 20) };
	nc.chatStream = function (b, k, m, p) { setTimeout(() => { try { window.__noriChatDone && window.__noriChatDone(JSON.stringify({ok: true, content: "嗯。"})) } catch (e) {} }, 30) };
	return true;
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
	const seed = {apiKey: "sk-llm", baseUrl: "https://api.probe.test", model: "m",
		// ⚠ 必须显式选千问：TTS 页默认是 fish，声音克隆那一整段在 cosyvoice 分支里（v-if）
		ttsProvider: "cosyvoice", cosyApiKey: "sk-cosy-probe", cosyModel: "cosyvoice-v3.5-flash"}

	/* ================= A. 预设音色克隆 ================= */
	await send("Page.navigate", {url: `http://127.0.0.1:8123/assets/web/index.html?seed=${b64(seed)}`}, sessionId)
	await sleep(4300)
	await evalJs(`localStorage.setItem("intro_seen_v1","1"); localStorage.setItem("storage_asked","1")`)
	await evalJs(`document.querySelector(".intro-mask")?.remove()`)
	await evalJs(FAKE)

	// 设置 → 语音服务（TTS）
	await evalJs(`[...document.querySelectorAll(".fab")].find(x => /设置/.test(x.textContent))?.click()`)
	await sleep(900)
	await evalJs(`document.querySelector(".settings-tts-entry button")?.click()`)
	await sleep(1200)
	const hasTtsPage = await evalJs(`!!document.querySelector(".tts-page")`)
	check("① 进得了「语音服务」页", hasTtsPage === true, String(hasTtsPage))

	const clickVoiceButton = text => evalJs(`[...document.querySelectorAll(".tts-page button")]
		.find(button => button.textContent.trim() === ${JSON.stringify(text)})?.click()`)
	const setKey = value => evalJs(`(() => {
		const input = document.querySelector('.tts-page input[aria-label="千问 API Key"]')
		input.value = ${JSON.stringify(value)}
		input.dispatchEvent(new Event("input", {bubbles:true}))
	})()`)
	await setKey("")
	await clickVoiceButton("一键克隆预设音色")
	check("未配置千问时仅提示填写密钥，不请求音频", await evalJs(`window.__cloneCalls.length === 0 &&
		document.querySelector(".tts-page").textContent.includes("请先填写千问 API Key")`))
	await setKey(seed.cosyApiKey)
	await clickVoiceButton("选择音频文件")
	await clickVoiceButton("创建克隆音色")
	check("文件克隆只走文件接口，失败后允许改用预设", await evalJs(`window.__fileCalls === 1 &&
		window.__cloneCalls.length === 0 && document.querySelector(".tts-page").textContent.includes("模拟文件创建失败")`))

	const clicked = await evalJs(`(() => {
		const b = [...document.querySelectorAll(".tts-page button")].find(x => /一键克隆|内置音频/.test(x.textContent))
		if (!b) return "没找到按钮"
		b.click(); b.click(); return "clicked"
	})()`)
	check("② 有「一键克隆预设音色」按钮且能点开", clicked === "clicked", String(clicked))
	await sleep(500)
	check("③ 直接创建音色，无答题弹窗", await evalJs(`!document.querySelector(".gate-mask, .gate-input")`))
	check("④ 审核期间禁止重复创建", await evalJs(`[...document.querySelectorAll(".tts-page button")].some(b =>
		/克隆预设音色/.test(b.textContent) && b.disabled)`))
	const calls = await evalJs(`window.__cloneCalls || []`)
	check("⑨ 连点仅调用一次预设音色桥", calls.length === 1, JSON.stringify(calls))
	check("⑩ 参数 = (千问 Key, 当前模型, 前缀)", calls[0] && calls[0][0] === "sk-cosy-probe" && calls[0][1] === "cosyvoice-v3.5-flash" && !!calls[0][2], JSON.stringify(calls[0]))
	// 轮询是 5 秒一次，等它跑完一轮
	await sleep(6500)
	const saved = await evalJs(`(() => {
		const s = (() => { try { return JSON.parse(window.NoriChat.readFile("settings.json") || "{}") } catch { return {} } })()
		return {voice: s.cosyVoice || "", list: (s.cosyCloneVoices || []).map(v => v.id + "@" + v.model),
			msg: document.querySelector(".tts-page")?.textContent.includes("审核通过")}
	})()`)
	check("⑪ 审核通过后音色被选为当前音色", saved.voice === "nori-probe-voice", JSON.stringify(saved))
	check("⑫ 音色↔模型绑定被持久化（防跨模型用错音色）", (saved.list || []).some(x => x === "nori-probe-voice@cosyvoice-v3.5-flash"), JSON.stringify(saved.list))
	check("⑬ 审核结果在语音页展示", saved.msg === true, JSON.stringify(saved))

	/* ---- 参考音频改为**联网下载**（2026-10-01 用户要求：不许打进包）---- */
	check("⑯ 桥收到的参数只有 3 个（key/model/prefix，不再有 variant）", calls[0] && calls[0].length === 3, JSON.stringify(calls[0]))
	const uiState = await evalJs(`(() => {
		const sel = [...document.querySelectorAll(".tts-page select")].some(x => [...x.options].some(o => /原版保真/.test(o.textContent)))
		const hint = [...document.querySelectorAll(".tts-page .hint")].map(h => h.textContent).join(" | ")
		const btn = [...document.querySelectorAll(".tts-page button")].some(b => /一键克隆预设音色/.test(b.textContent))
		return {hasRefSelect: sel, btn, netHint: /联网下载/.test(hint), uploadHint: /上传给千问/.test(hint)}
	})()`)
	check("⑰ 界面上不再有「参考音频」切换器（只剩单一预设源）", uiState.hasRefSelect === false, JSON.stringify(uiState))
	check("⑱ 按钮与提示写明联网下载和上传给千问", uiState.btn === true && uiState.netHint === true && uiState.uploadHint === true, JSON.stringify(uiState))
	const goneAsset = await evalJs(`(() => { try { return window.NoriChat.readFile("assets/voice/nori-ref.wav") } catch (e) { return "err" } })()`)
	check("⑲ 前端不再引用包内音频文件（读不到才对）", !goneAsset || goneAsset === "err" || goneAsset === "", String(goneAsset).slice(0, 40))
	await evalJs(`(() => {
		const select = document.querySelector('select[aria-label="千问语音模型"]')
		select.value = "qwen-audio-4-tts"
		select.dispatchEvent(new Event("change", {bubbles:true}))
		window.NoriChat.createQwen4Voice = (base, key, prefix, preset) => {
			window.__q4 = {base, preset, prefix}
			window.__noriClonePresetRes(JSON.stringify({ok:true,voice_id:"qwen-audio-4-tts-myvoice-abc"}))
		}
		window.NoriChat.queryQwen4Voice = (base, key, id) => {
			window.__q4.match = base === window.__q4.base && id === "qwen-audio-4-tts-myvoice-abc"
			window.__noriCloneQueryRes(JSON.stringify({ok:true,status:"OK",target_model:"qwen-audio-4-tts"}))
		}
	})()`)
	await clickVoiceButton("一键克隆预设音色")
	await sleep(5500)
	check("千问 4 在同一工作空间创建并审核音色，保存正确绑定", await evalJs(`(() => {
		const saved = JSON.parse(window.NoriChat.readFile("settings.json"))
		return window.__q4?.preset && window.__q4.match && saved.cosyVoice === "qwen-audio-4-tts-myvoice-abc" &&
			saved.cosyCloneVoices.some(v=>v.id===saved.cosyVoice && v.model==="qwen-audio-4-tts")
	})()`))
	/* ================= B. 引导里的 Steam 愿望单 ================= */
	await evalJs(`localStorage.removeItem("intro_seen_v1")`)
	await send("Page.reload", {}, sessionId)
	await sleep(4300)
	await evalJs(FAKE)
	await evalJs(`document.querySelector(".intro-body .choices button")?.click()`)
	await evalJs(`document.querySelector(".intro-body summary")?.click()`)
	const steamBtn = await evalJs(`(() => { const b = document.querySelector(".intro-steam"); return b ? b.textContent.trim() : null })()`)
	check("⑭ 引导致谢有「加入 Steam 愿望单」", steamBtn !== null && /Steam/.test(steamBtn), String(steamBtn))
	await evalJs(`document.querySelector(".intro-steam")?.click()`)
	await sleep(400)
	const opened = await evalJs(`window.__opened || []`)
	check("⑮ 点击后走原生 openExternal 且 URL 正确", opened[0] === STEAM, JSON.stringify(opened))
	/* 项目仓库：与愿望单同款的一键跳转（2026-10-02 用户要求） */
	const repoBtn = await evalJs(`(() => { const b = document.querySelector(".intro-repo"); return b ? b.textContent.trim() : null })()`)
	check("⑳ 引导致谢有「项目仓库」一键跳转按钮", repoBtn !== null && /仓库/.test(repoBtn), String(repoBtn))
	await evalJs(`document.querySelector(".intro-repo")?.click()`)
	await sleep(400)
	const opened2 = await evalJs(`window.__opened || []`)
	check("㉑ 点击后走原生 openExternal 且 URL = 公开仓库", opened2[1] === REPO, JSON.stringify(opened2))
} catch (e) {
	check("执行过程未抛异常", false, String(e?.message ?? e))
} finally {
	const passed = results.filter(r => r.cond).length
	console.log(`\n${passed}/${results.length} passed`)
	if (passed !== results.length) process.exitCode = 1
	replies.clear()
	try { ws?.close() } catch { /* 忽略 */ }
	edge.kill()
}

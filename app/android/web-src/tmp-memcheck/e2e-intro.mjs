// Browser regression for first-run setup, persistence and chat.
import {requireEdgeBinary} from "../scripts/testing/edge-path.mjs"
import {createCdpReplies} from "../scripts/testing/cdp-replies.mjs"
import {spawn} from "node:child_process"
import {mkdtempSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"

const EDGE = requireEdgeBinary()
const PORT = 9405
const profile = mkdtempSync(join(tmpdir(), "nori-intro-"))
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
	"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=520,900", "about:blank"], {stdio: "ignore"})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let id = 0
const replies = createCdpReplies(25000)
let ws
const send = (method, params = {}, sessionId) => {
	const m = ++id
	ws.send(JSON.stringify({id: m, method, params, ...(sessionId ? {sessionId} : {})}))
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

/** 在页面里钩住 Audio: 记录被播放的音效路径与次数 (用来证明"真的调了音效") */
const HOOK_AUDIO = `(() => {
	window.__sfxLog = [];
	const Orig = window.Audio;
	window.Audio = function (src) {
		const a = new Orig(src);
		const op = a.play.bind(a);
		a.play = function () { window.__sfxLog.push(String(src)); return op().catch(() => {}); };
		return a;
	};
	window.Audio.prototype = Orig.prototype;
	return true;
})()`

try {
	ws = new WebSocket(await wsUrl())
	await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
	const jsErrors = []
	ws.onmessage = (ev) => {
		const m = JSON.parse(ev.data)
		if (m.method === "Runtime.exceptionThrown") jsErrors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || "?")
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
	const nav = async () => {
		await send("Page.navigate", {url: "http://127.0.0.1:8123/assets/web/index.html"}, sessionId)
		await sleep(4200)
		await evalJs(HOOK_AUDIO)   // 页面内钩子 (导航后要重装)
	}

	// Retain the mock settings file across page reloads, just like the native bridge.
	await send("Page.addScriptToEvaluateOnNewDocument", {source: `
		window.NoriShare = {peek: () => sessionStorage.getItem("cold-share") || "",
			acknowledge: id => {
				if (JSON.parse(sessionStorage.getItem("cold-share") || "null")?.id !== id) return false;
				sessionStorage.removeItem("cold-share"); return true;
			}};
		let bridge;
		Object.defineProperty(window, "NoriChat", {configurable:true, get:() => bridge, set: original => {
			const read = original.readFile, write = original.writeFile;
			const reply = () => setTimeout(() => window.__noriChatDone?.(JSON.stringify({ok:true,content:"你好呀！"})), 15);
			bridge = {...original, isStorageReady:() => true,
				hasAllFilesAccessJs:() => !!window.__granted, requestAllFilesAccess:() => { window.__requested = true },
				readFile:name => name === "settings.json" ? sessionStorage.getItem("mock-settings") || read(name) : read(name),
				writeFile:(name, value) => {
					if (name === "settings.json") {
						if (window.__failSave) return "err:fixture";
						sessionStorage.setItem("mock-settings", value);
					}
					return write(name, value);
				},
				fetchModels:base => {
					window.__modelsBase = base;
					setTimeout(() => window.__noriModelsRes?.(JSON.stringify({ok:true,models:["test-a","test-b"]})), 10);
				},
				chatRequest:(requestId, base, key, model, body) => {
					const list = JSON.parse(body);
					window.__testGreeting = list.length === 1 && list[0].role === "user" && list[0].content.includes("连接测试");
					setTimeout(() => window.__noriChatRes?.(JSON.stringify({requestId,ok:true,content:"测试收到"})), 10);
				},
				chatStream:reply, memoryDispatchToken:() => "browser",
				chatStreamWithMemory:() => { window.__noriChatDispatched?.(); reply() }
			};
		}});
	`}, sessionId)
	const click = async selector => {
		await evalJs(`document.querySelector(${JSON.stringify(selector)}).click()`)
		await sleep(150)
	}
	const fill = async (selector, value) => {
		await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", {bubbles:true})) })()`)
	}
	const contains = text => evalJs(`document.querySelector(".intro")?.innerText.includes(${JSON.stringify(text)})`)
	const stepIs = n => contains(`第 ${n} / 4 步`)
	const buttonsFit = () => evalJs(`(() => {
		const panel = document.querySelector(".intro").getBoundingClientRect();
		return [...document.querySelectorAll(".intro button")].filter(b => b.offsetWidth).every(b => {
			const r = b.getBoundingClientRect();
			return r.left >= panel.left && r.right <= panel.right + 1 && r.top >= 0 && r.bottom <= innerHeight + 1;
		});
	})()`)
	await nav()
	check("新装且基础存储就绪时也会打开引导", await stepIs(1))
	await click(".intro-body > button")
	check("申请已送达，仍等系统确认", await evalJs("window.__requested === true") && !await contains("已允许访问所有文件。"))
	await evalJs("window.__granted = true; window.dispatchEvent(new Event('focus'))")
	check("返回后按实际权限更新", await contains("已允许访问所有文件。"))
	await click(".intro-body summary")
	check("能展开作者、致谢及外部链接", await contains("亓才孑") && await contains("白夜 Tira") && await contains("加入 Steam 愿望单"))
	await send("Emulation.setDeviceMetricsOverride", {width:360,height:640,deviceScaleFactor:1,mobile:true}, sessionId)
	check("窄屏致谢与导航按钮完整可见", await buttonsFit())
	await click(".intro-next")
	await click(".intro-next")
	check("缺少连接信息时留在表单并提示", await stepIs(2) && await contains("请填写有效"))
	check("首次引导预填 DeepSeek，并提示粘贴密钥和加载模型", await contains("已填好 DeepSeek") &&
		await contains("加载模型列表") && await evalJs('document.querySelector(".intro input[type=url]").value === "https://api.deepseek.com"'))
	await fill(".intro input[type=password]", "fixture-only")
	await click(".intro .intro-links button")
	check("不修改地址即可从 DeepSeek 加载文字模型", await evalJs('window.__modelsBase === "https://api.deepseek.com" && document.querySelector(".intro select")?.value === "test-a"'))
	await fill(".intro input[type=url]", "http://intro.test/v1")
	await click(".intro .secret-field button")
	check("引导可以临时查看密钥", await evalJs('document.querySelector(".intro .secret-field input").type === "text"'))
	await evalJs("window.dispatchEvent(new Event('nori-app-pause'))")
	check("暂停时重新遮挡密钥", await evalJs('document.querySelector(".intro .secret-field input").type === "password"'))
	await fill(".intro label:last-of-type input", "custom-intro-model")
	await click(".intro-next")
	check("旧 HTTP 地址可编辑，禁止保存、列模型和测试回复", await stepIs(2) &&
		await evalJs('document.querySelector(".intro .intro-links button").disabled && document.querySelector(".intro .probe button").disabled'))
	await fill(".intro input[type=url]", "https://intro.test/v1")
	await click(".intro .intro-links button")
	check("通过桥加载可选择的模型", await evalJs('document.querySelector(".intro select")?.options.length === 3'))
	const modelInput = ".intro label:last-of-type input"
	await fill(modelInput, "custom-intro-model")
	await click(".intro .probe button")
	check("独立测试回复只传固定问候，无需保存", await contains("测试成功") &&
		await evalJs('window.__testGreeting && !JSON.parse(sessionStorage.getItem("mock-settings") || "{}").apiKey'))
	await evalJs("window.__failSave = true")
	await click(".intro-next")
	check("保存失败保留表单，允许重试", await stepIs(2) && await contains("设置保存失败") && await evalJs('!JSON.parse(sessionStorage.getItem("mock-settings") || "{}").apiKey'))
	await evalJs("window.__failSave = false")
	await click(".intro-next")
	check("保存设置后进入可选的语音步骤", await stepIs(3) && await contains("custom-intro-model"))
	await click(".intro-prev")
	check("返回可修改已填写的模型", await stepIs(2) && await evalJs(`document.querySelector(${JSON.stringify(modelInput)}).value === "custom-intro-model"`))
	await click(".intro-next")
	await click(".intro-body > button")
	await click(".tts-page .primary")
	check("未配置语音时保留表单并提示", await evalJs('!!document.querySelector(".tts-page [role=alert]")'))
	await click(".tts-page input[type=checkbox]")
	await fill(".tts-page input[placeholder*='fish.audio']", "fixture-voice")
	await click(".tts-page .primary")
	await sleep(350)
	check("保存语音后回到引导最后一步", await stepIs(4) && await evalJs('JSON.parse(sessionStorage.getItem("mock-settings")).ttsEnabled === true'))
	await fill(".intro label input", "你好 Nori")
	check("发送按钮在手机视口内", await buttonsFit())
	await click(".intro-next")
	await sleep(800)
	check("首句与回复进入普通聊天记录", await evalJs(`!document.querySelector(".intro-mask") && document.querySelector(".chat-history")?.innerText.includes("你好 Nori") && document.querySelector(".chat-history")?.innerText.includes("你好呀！")`))
	check("已写入已读标记，切换步骤播放按键音", await evalJs('localStorage.getItem("intro_seen_v1") === "1" && window.__sfxLog.some(s => /button_click/.test(s))'))
	const pressText = async (selector, label) => {
		await evalJs(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`)
		await sleep(300)
	}
	await click(".composer-more > button")
	await pressText(".composer-more [role=menuitem]", "一起专注")
	check("更多里的专注使用刚才的聊天目标，等待确认", await evalJs('document.querySelector(".focus-goal-input input").value === "你好 Nori" && !!document.querySelector(".focus-primary")'))
	await click(".sheet-head .x")
	await sleep(350)
	await evalJs('document.querySelector(".bubble-wrap.assistant .bubble").dispatchEvent(new PointerEvent("pointerdown", {bubbles:true,pointerType:"touch",isPrimary:true,button:0}))')
	await sleep(700)
	await pressText(".bookmarks button", "收藏这句话")
	check("收藏保存在独立文件，可搜索原话", await evalJs('JSON.parse(window.NoriChat.readFile("chat-bookmarks.json")).items[0].text === "你好呀！"'))
	await fill(".bookmarks input", "没有这一句")
	check("搜索无结果有反馈", await evalJs('document.querySelector(".bookmarks").innerText.includes("没有找到")'))
	await fill(".bookmarks input", "你好")
	await pressText(".bookmarks article button", "回到原对话")
	check("定位到原消息", await evalJs('document.activeElement?.classList.contains("assistant")'))
	await click(".composer-more > button")
	await pressText(".composer-more [role=menuitem]", "收藏的回复")
	await pressText(".bookmarks article button", "取消收藏")
	check("取消收藏写回文件", await evalJs('JSON.parse(window.NoriChat.readFile("chat-bookmarks.json")).items.length === 0'))
	await click(".sheet-head .x")
	await sleep(350)
	await fill(".chat-input textarea", "原有草稿")
	await evalJs(`window.__shares = [{id:"1",text:"一段分享"},{id:"2",text:"第二条"}];
		window.NoriShare = {peek:()=>window.__shares.length ? JSON.stringify(window.__shares[0]) : "",
			acknowledge:id=>window.__shares[0]?.id === id && !!window.__shares.shift()};
		window.dispatchEvent(new Event("nori-shared-text"))`)
	await fill(".share-preview textarea", "编辑后的分享")
	await pressText(".share-preview button", "加入聊天草稿")
	check("连续分享逐条预览", await evalJs('document.querySelector(".share-preview textarea").value === "第二条"'))
	await pressText(".share-preview button", "丢弃这条分享")
	check("分享留在原有草稿且没有自动发送", await evalJs('document.querySelector(".chat-input textarea").value.includes("原有草稿") && document.querySelector(".chat-input textarea").value.includes("编辑后的分享") && document.querySelectorAll(".bubble-wrap.user").length === 1'))
	await evalJs('sessionStorage.setItem("cold-share", JSON.stringify({id:"cold",text:"冷启动前收到的分享"}))')
	await nav()
	check("启动后读取原生待处理分享", await evalJs('document.querySelector(".share-preview textarea").value === "冷启动前收到的分享"'))
	await pressText(".share-preview button", "加入聊天草稿")
	check("确认后只带入草稿并移出分享队列", await evalJs('!sessionStorage.getItem("cold-share") && document.querySelector(".chat-input textarea").value === "冷启动前收到的分享"'))
	check("重新启动后不再自动弹出", !await evalJs('!!document.querySelector(".intro-mask")'))
	await click(".side-rail-handle")
	await evalJs('[...document.querySelectorAll(".side-action")].find(b => b.innerText.includes("设置")).click()')
	await sleep(500)
	check("普通设置显示重启读回的手填模型", await evalJs('document.querySelector(".model-pick select").value === "custom-intro-model"'))
	await click(".settings-intro-entry")
	check("设置入口从第一步重新开始", await stepIs(1))
	await click(".intro-next")
	check("重启后保留自定义地址并切换引导文案", await contains("其他服务商") && !await contains("已填好 DeepSeek") &&
		await evalJs('document.querySelector(".intro input[type=url]").value === "https://intro.test/v1"'))
	check("已保存的配置可以直接复用", await evalJs(`document.querySelector(${JSON.stringify(modelInput)}).value === "custom-intro-model"`))
	await fill(modelInput, "discard-me")
	await click(".intro-skip")
	await sleep(400)
	check("跳过时保留原配置并回到设置", await evalJs('!document.querySelector(".intro-mask") && document.querySelector(".model-pick select").value === "custom-intro-model"'))
	check("全程无未捕获 JS 异常", jsErrors.length === 0, JSON.stringify(jsErrors.slice(0, 3)))

	const failed = results.filter(r => !r.cond)
	console.log(`\n${results.length - failed.length}/${results.length} passed`)
	if (failed.length) { process.exitCode = 1; console.log("FAILED:", failed.map(f => f.name).join(" | ")) }
} catch (e) {
	console.error("探针异常:", e?.message || e)
	process.exitCode = 2
} finally {
	replies.clear()
	try { ws?.close() } catch { /* 忽略 */ }
	edge.kill()
	await sleep(400)
	try { rmSync(profile, {recursive: true, force: true}) } catch { /* 忽略 */ }
}

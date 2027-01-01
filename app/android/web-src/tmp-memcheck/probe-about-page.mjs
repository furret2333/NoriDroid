/* 探针: 应用内「关于 / 隐私 / 开源许可」页（2026-10-02 用户要求）
 *
 * 走的是**用户真正会走的那条路**（不是"源码里有没有那段文字"）：
 *   ① 设置面板底部有入口按钮（且它确实在 .settings-row 里）
 *   ② **顶部第一块 .settings-row 仍是人设行**（这次不许动人设区，作回归护栏）
 *   ③ 点入口 → 用现有 sheet 面板机制打开（sheet 还在，标题变成「关于 / 隐私 / 开源许可」），页面可见有尺寸
 *   ④ 版本号与 app/android/app/build.gradle 的 versionName 一致（防版本漂移）
 *   ⑤~⑧ **正文（document.body.innerText）里四项关键内容同时存在，缺一不可**：
 *      GPL-3.0（+ 上游 DeepEr / 修改版声明）· Live2D + 专有协议链接 · 卸载丢数据警告 · Vue（第三方许可）· 471419518（反馈群）
 *   ⑨ 隐私三件套：联网做什么 / 存在哪（公共下载目录 vs 应用私有目录）/ 权限用途（INTERNET·悬浮窗·通知·所有文件访问）
 *   ⑩ 许可清单与「不随包分发」声明（人设/音效/参考音频/模型）
 *   ⑪ 页内链接真的可点：仓库 → openExternal(仓库 URL)，Live2D 协议 → openExternal(协议 URL)
 *
 * 运行: node tmp-memcheck/probe-about-page.mjs   (需 harness 在 8123)
 */
import {requireEdgeBinary} from "../scripts/testing/edge-path.mjs"
import {createCdpReplies} from "../scripts/testing/cdp-replies.mjs"
import {spawn} from "node:child_process"
import {mkdtempSync, readFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {fileURLToPath} from "node:url"

const EDGE = requireEdgeBinary()
const PORT = 9456
const REPO = "https://github.com/furret2333/NoriDroid"
const EULA = "https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html"
const profile = mkdtempSync(join(tmpdir(), "nori-about-"))
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
	"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=520,900", "about:blank"], {stdio: "ignore"})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let id = 0
const replies = createCdpReplies(25000)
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

/** 版本号的**唯一权威来源**: app/android/app/build.gradle 的 versionName。
 *  探针直接读它来对页面上的版本 —— 免得"页面上写的版本"和"真正打包的版本"各说各话。 */
const gradleVersion = (() => {
	try {
		const txt = readFileSync(fileURLToPath(new URL("../../app/build.gradle", import.meta.url)), "utf-8")
		return (txt.match(/versionName\s+"([^"]+)"/) || [])[1] || ""
	} catch { return "" }
})()

/* 假桥: 只加 openExternal（记录被打开的外链）+ 在线人数心跳（返回固定值），
   其余沿用 harness 注入的那套。在线人数默认未配置（PRESENCE_URL 为空），
   所以这里用 window.__noriPresenceUrl 运行时覆盖 + __noriPresenceRefresh 触发一次。 */
const FAKE = `(() => {
	window.__opened = [];
	const nc = window.NoriChat || (window.NoriChat = {});
	nc.openExternal = function (url) { window.__opened.push(url) };
	window.__noriPresenceUrl = "https://presence.probe.test";
	window.__noriPresenceFetch = false;   // 探针强制走假原生桥，别去真的 fetch probe.test
	nc.presencePing = function (url, id, version, key) {
		window.__noriPresenceGot = {url: url, id: id, version: version, key: key};
		setTimeout(function () {
			window.__noriPresenceRes && window.__noriPresenceRes(JSON.stringify({
				ok: true, online: 128, today: 4567, ts: Date.now(),
			}));
		}, 20);
	};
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
	const seed = {apiKey: "sk-llm", baseUrl: "https://api.probe.test", model: "m", ttsProvider: "cosyvoice"}

	await send("Page.navigate", {url: `http://127.0.0.1:8123/assets/web/index.html?seed=${b64(seed)}`}, sessionId)
	await sleep(4300)
	await evalJs(`localStorage.setItem("intro_seen_v1","1"); localStorage.setItem("storage_asked","1")`)
	await evalJs(`document.querySelector(".intro-mask")?.remove()`)
	await evalJs(FAKE)
	/* 在线人数（2026-10-21）: 注入地址后补一次心跳，让关于页有数可显示 */
	await evalJs(`window.__noriPresenceRefresh && window.__noriPresenceRefresh()`)
	await sleep(700)

	/* ================= ① 设置面板里的入口 ================= */
	await evalJs(`[...document.querySelectorAll(".fab")].find(x => /设置/.test(x.textContent))?.click()`)
	await sleep(900)
	const entry = await evalJs(`(() => {
		const sheet = document.querySelector(".sheet")
		if (!sheet) return {ok: false, why: "设置面板没打开"}
		const body = sheet.querySelector(".sheet-body")
		const btn = [...body.querySelectorAll("button")].find(b => /关于/.test(b.textContent))
		const row = btn ? btn.closest(".settings-bottom-actions") : null
		const rows = [...body.querySelectorAll(".settings-row")]
		return {ok: true, title: (sheet.querySelector(".sheet-title") || {}).textContent || "",
			hasEntry: !!btn, entryText: btn ? btn.textContent.replace(/\\s+/g, " ").trim() : "",
			inSettingsRow: !!row, rowIndex: row ? rows.indexOf(row) : -1,
			firstRow: rows[0] ? rows[0].textContent.replace(/\\s+/g, " ").trim().slice(0, 60) : "",
			aboutAlready: !!document.querySelector(".about-page"),
			rowsText: rows.map(r => (r.innerText || r.textContent || "").trim()).join(" | "),
			presenceText: (() => { const n = sheet.querySelector(".settings-bottom-actions .settings-presence"); return n ? n.textContent.replace(/\\s+/g, " ").trim() : "" })(),
			presenceHint: (() => { const n = sheet.querySelector(".settings-bottom-actions .settings-presence-hint"); return n ? n.textContent.trim() : "" })()}
	})()`)
	console.log(`   设置面板: ${JSON.stringify(entry)}`)
	check("① 设置面板里有「关于 / 隐私 / 开源许可」入口按钮", entry.ok === true && entry.hasEntry === true, JSON.stringify(entry))
	check("② 入口位于新版设置页底部操作区", entry.inSettingsRow === true, JSON.stringify(entry))
	check("③ 基础设置里「人设文案」行仍在（这次不许动人设区）",
		/人设文案/.test(entry.rowsText || ""), JSON.stringify(entry.rowsText || "").slice(0, 200))
	check("④ 打开设置时关于页还没渲染（是点出来的，不是一直挂在 DOM 里）", entry.aboutAlready === false, JSON.stringify(entry))
	check("④-d 设置一级页直接显示在线人数（开源许可入口下方）",
		/此刻在线/.test(entry.presenceText || "") && /128 位同好/.test(entry.presenceText || ""),
		JSON.stringify({text: entry.presenceText, hint: entry.presenceHint}))

	/* 在线人数（2026-10-21）: 开关在「进阶设置 → 更多工具」里；未配置计数服务时整块不出现，
	   探针通过 window.__noriPresenceUrl + __noriPresenceRefresh 把地址注进去后再验。 */
	await evalJs(`(() => {
		const tab = [...document.querySelectorAll(".settings-tabs button")].find(b => /进阶/.test(b.textContent));
		tab && tab.click();
		const det = [...document.querySelectorAll(".settings-section")].find(d => /更多工具/.test(d.querySelector("summary")?.textContent || ""));
		if (det) det.open = true;
		return true;
	})()`)
	await sleep(350)
	const presenceRow = await evalJs(`(() => {
		const lab = [...document.querySelectorAll(".settings-row label")].find(l => /显示在线人数/.test(l.textContent));
		return {ok: !!lab, hint: lab ? (lab.closest(".settings-row").querySelector(".hint")?.textContent || "") : ""}
	})()`)
	check("④-b 设置「更多工具」里有在线人数开关 + 隐私口径说明",
		presenceRow.ok === true && /匿名心跳/.test(presenceRow.hint), JSON.stringify(presenceRow))
	const presenceGot = await evalJs(`window.__noriPresenceGot || null`)
	check("④-c 心跳打到 /v1/heartbeat（不是服务根地址），版本号/32 位安装 ID/apikey 正确",
		!!presenceGot && presenceGot.url === "https://presence.probe.test/v1/heartbeat" &&
			presenceGot.version === gradleVersion && /^[a-f0-9]{32}$/.test(String(presenceGot.id || "")) &&
			typeof presenceGot.key === "string" && presenceGot.key.length > 10,
		JSON.stringify(presenceGot))
	await evalJs(`[...document.querySelectorAll(".settings-tabs button")].find(b => /基础/.test(b.textContent))?.click()`)
	await sleep(300)

	/* ================= ② 点开 → 现有 sheet 面板机制里可见 ================= */
	await evalJs(`(() => { const b = [...document.querySelectorAll(".sheet .sheet-body button")].find(x => /关于/.test(x.textContent)); b && b.click(); return !!b })()`)
	await sleep(600)
	const page = await evalJs(`(() => {
		const sheet = document.querySelector(".sheet")
		const pg = document.querySelector(".about-page")
		if (!sheet || !pg) return {ok: false, sheet: !!sheet, page: !!pg}
		const r = pg.getBoundingClientRect()
		const cs = getComputedStyle(pg)
		const body = sheet.querySelector(".sheet-body")
		const first = pg.querySelector(".about-sec")
		const fr = first ? first.getBoundingClientRect() : null
		return {ok: true, title: (sheet.querySelector(".sheet-title") || {}).textContent || "",
			mask: !!document.querySelector(".sheet-mask"), w: Math.round(r.width), h: Math.round(r.height),
			right: Math.round(r.right), vw: innerWidth, display: cs.display, visibility: cs.visibility,
			secs: pg.querySelectorAll(".about-sec").length,
			scrollTop: body ? Math.round(body.scrollTop) : -1,
			firstSecTop: fr ? Math.round(fr.top) : null,
			bodyTop: body ? Math.round(body.getBoundingClientRect().top) : null,
			firstSecText: first ? first.textContent.replace(/\\s+/g, " ").trim().slice(0, 24) : "",
			text: document.body.innerText}
	})()`)
	check("⑤ 点入口后关于页可见（在 sheet 里、有尺寸、没被隐藏）",
		page.ok === true && page.w > 0 && page.h > 0 && page.display !== "none" && page.visibility !== "hidden",
		JSON.stringify({ok: page.ok, w: page.w, h: page.h, display: page.display}))
	check("⑥ 用的是现有 sheet 面板机制（sheet-mask + 标题变成关于页）",
		page.mask === true && /关于/.test(page.title || ""), JSON.stringify({mask: page.mask, title: page.title}))
	check("⑦ 页面不横向溢出（右边不出视口）", page.right <= page.vw + 1, JSON.stringify({right: page.right, vw: page.vw}))
	check("⑧ 四块内容都在（版本 / 隐私 / 许可 / 反馈）", page.secs >= 4, `secs=${page.secs}`)
	/* 入口在设置面板最下面, 而 .sheet-body 的滚动位置跨面板保留 —— 不滚回顶部的话点进来会直接落在
	   「开源许可」那一屏, 用户看不到开头的「版本」。 */
	check("⑧-b 点开后停在页面顶部（scrollTop=0 且第一块「版本」在可视区内）",
		page.scrollTop === 0 && page.firstSecTop !== null && page.bodyTop !== null && page.firstSecTop >= page.bodyTop - 1,
		JSON.stringify({scrollTop: page.scrollTop, firstSecTop: page.firstSecTop, bodyTop: page.bodyTop, first: page.firstSecText}))

	/* ================= ③ 关键内容: 全部用 document.body.innerText 断言 ================= */
	const txt = String(page.text || "")
	const has = (re) => re.test(txt)
	const miss = (label, re) => check(label, has(re), `正文里找不到 ${re}`)

	/* 版本 + 上游声明 */
	check("⑨ 版本号与 build.gradle 的 versionName 一致 (页面上 v" + gradleVersion + ")",
		!!gradleVersion && txt.includes(gradleVersion), `gradle=${gradleVersion} | 页面片段=${txt.slice(0, 120)}`)
	miss("⑩ 含上游声明「衍生自 DeepEr」", /衍生自[\s\S]{0,40}DeepEr/)
	miss("⑪ 含 GPL-3.0", /GPL-3\.0/)
	miss("⑫ 含「本项目为修改版」声明", /修改版/)
	miss("⑬ 含本项目仓库链接文本", /github\.com\/furret2333\/NoriDroid/)

	/* 在线人数（2026-10-23 用户要求）: 已从关于页移到设置一级页，关于页不应再重复显示 */
	check("⑬-b 关于页不再重复显示在线人数（已移到设置一级页）", !/此刻在线/.test(txt), txt.slice(0, 120))
	miss("⑬-c 隐私说明含「在线人数 —— 匿名心跳」口径", /在线人数[\s\S]{0,80}匿名心跳/)

	/* 隐私说明 */
	miss("⑭ 含「卸载会丢数据」警告", /卸载/)
	miss("⑮ 卸载说明写明「公共目录不丢 / 私有目录会清」", /卸载后一般仍在/)
	miss("⑯ 含联网事项: LLM 对话 / TTS 朗读 / 一键克隆 / 下载音效",
		/LLM 对话[\s\S]*TTS 朗读[\s\S]*一键克隆[\s\S]*下载音效/)
	miss("⑰ 含存储位置: 公共下载目录 + 应用私有目录",
		/公共下载目录[\s\S]*应用私有目录/)
	miss("⑱ 含 Download\/NoriDroid 具体路径", /Download\/NoriDroid/)
	miss("⑲ 含权限用途: INTERNET / 悬浮窗 / 通知 / 所有文件访问",
		/INTERNET[\s\S]*悬浮窗[\s\S]*通知[\s\S]*所有文件访问/)

	/* 开源许可 */
	miss("⑳ 含 Vue 3 第三方许可", /Vue 3[\s\S]{0,40}MIT/)
	miss("㉑ 含 live2d-easy-control（被打补丁=修改版）", /live2d-easy-control[\s\S]{0,120}打过补丁/)
	miss("㉒ 含 AndroidX / androidx.webkit (Apache-2.0)", /androidx\.webkit[\s\S]{0,40}Apache-2\.0/)
	miss("㉓ 含 Kotlin stdlib (Apache-2.0)", /Kotlin stdlib[\s\S]{0,40}Apache-2\.0/)
	miss("㉔ 含 Live2D Cubism Core 专有许可 + 协议链接",
		/Live2D Cubism Core[\s\S]*live2d\.com\/eula\/live2d-proprietary-software-license-agreement_en\.html/)
	miss("㉕ 写明 Core 按原样分发、不修改、不置于开源许可之下",
		/按原样分发、不修改[\s\S]{0,40}不置于会允许第三方修改的开源许可之下/)
	miss("㉖ 含「不随包分发」声明（人设/音效/参考音频/模型）",
		/不随包分发[\s\S]*人设[\s\S]*音效[\s\S]*参考音频[\s\S]*模型/)
	miss("㉗ 指向仓库根 THIRD-PARTY.md", /THIRD-PARTY\.md/)

	/* 按展开项标题核对随包许可，避免新增非字体许可改变字体在页面中的位置。 */
	const licenses = await evalJs(`[...document.querySelectorAll("details.about-license")].map(d => ({
		title: d.querySelector("summary")?.textContent.trim() || "",
		text: d.querySelector(".about-license-text")?.textContent || ""
	}))`)
	const fontCount = licenses.filter(row => /SIL OFL 1\.1/.test(row.title)).length
	check("页面里有 2 份字体许可全文（霞鹜文楷 / 站酷快乐体）", fontCount === 2, String(fontCount))
	for (const [title, file, signature] of [
		["霞鹜文楷 LXGW WenKai · SIL OFL 1.1", "fonts/OFL-LXGWWenKai.txt", /LXGW/i],
		["站酷快乐体 ZCOOL KuaiLe · SIL OFL 1.1", "fonts/OFL-ZCOOLKuaiLe.txt", /ZCOOL/i],
		["jsoup · MIT", "jsoup-LICENSE.txt", /The MIT License/],
		["OkHttp / Okio · Apache 2.0", "Apache-2.0.txt", /Apache License/],
	]) {
		const matches = licenses.filter(row => row.title === title + " 许可全文")
		const text = matches[0]?.text || ""
		const expected = readFileSync(new URL("../src/assets/" + file, import.meta.url), "utf8")
		const normalize = value => value.replace(/\r\n/g, "\n").trim()
		check(title + " 许可可展开且与原文一致", matches.length === 1 && signature.test(text) &&
			(!file.startsWith("fonts/") || /SIL Open Font License/i.test(text)) &&
			normalize(text) === normalize(expected), JSON.stringify({matches: matches.length, file}))
	}

	/* 反馈渠道 */
	miss("㉘ 含反馈 QQ 群 471419518", /471419518/)

	/* ================= ④ 页内链接真的可点（走原生 openExternal） ================= */
	await evalJs(`(() => { const b = [...document.querySelectorAll(".about-page button")].find(x => /erhiolab\\/DeepEr/.test(x.textContent)); b && b.click(); return !!b })()`)
	await sleep(300)
	await evalJs(`(() => { const b = [...document.querySelectorAll(".about-page button")].find(x => /NoriDroid/.test(x.textContent)); b && b.click(); return !!b })()`)
	await sleep(300)
	await evalJs(`(() => { const b = [...document.querySelectorAll(".about-page button")].find(x => /live2d\\.com\\/eula/.test(x.textContent)); b && b.click(); return !!b })()`)
	await sleep(300)
	const opened = await evalJs(`window.__opened || []`)
	console.log(`   openExternal 收到的 URL: ${JSON.stringify(opened)}`)
	check("㉙ 点仓库链接走原生 openExternal 且 URL 正确", opened.includes(REPO), JSON.stringify(opened))
	check("㉚ 点 Live2D 协议链接走原生 openExternal 且 URL 正确", opened.includes(EULA), JSON.stringify(opened))
	check("㉛ 点上游链接走原生 openExternal 且 URL = erhiolab/DeepEr",
		opened.includes("https://github.com/erhiolab/DeepEr"), JSON.stringify(opened))

	check("㉜ 全程无未捕获 JS 异常", jsErrors.length === 0, JSON.stringify(jsErrors.slice(0, 3)))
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

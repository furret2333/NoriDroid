/* E2E: 设置一级菜单里的记忆条已收进「记忆库」二级菜单 (2026-09-26 用户要求)。
 *
 * 断言的是**真实 DOM**:
 *   ① 打开设置 → 一级页里**不再**有"陪着你的事(目标) / 历史总结"这些裸露列表, 但要有「记忆库」入口;
 *   ② 点入口 → 切到记忆库二级页, 目标 / 历史总结 / 长期记忆 三份都在;
 *   ③ 一级页里那些开关与操作按钮**必须还在** (别把设置项一起搬走了);
 *   ④ 全程无未捕获 JS 异常。
 *
 * 运行: node tmp-memcheck/e2e-mem-menu.mjs   (需 harness 在 8123)
 */
import {spawn} from "node:child_process"
import {mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
const PORT = 9403
const profile = mkdtempSync(join(tmpdir(), "nori-memmenu-"))
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
	"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=520,900", "about:blank"], {stdio: "ignore"})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let id = 0
const pending = new Map()
let ws
const send = (method, params = {}, sessionId) => {
	const m = ++id
	ws.send(JSON.stringify({id: m, method, params, ...(sessionId ? {sessionId} : {})}))
	return new Promise((res, rej) => {
		pending.set(m, {res, rej})
		setTimeout(() => { if (pending.has(m)) { pending.delete(m); rej(new Error("超时 " + method)) } }, 25000)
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

try {
	ws = new WebSocket(await wsUrl())
	await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
	const jsErrors = []
	ws.onmessage = (ev) => {
		const m = JSON.parse(ev.data)
		if (m.method === "Runtime.exceptionThrown") {
			jsErrors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || "?")
		}
		if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result) }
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

	const mobileViewport = {width: 390, height: 900, deviceScaleFactor: 1, mobile: true}
	await send("Emulation.setDeviceMetricsOverride", mobileViewport, sessionId)
	await send("Page.addScriptToEvaluateOnNewDocument", {
		source: "localStorage.setItem('intro_seen_v1','1'); localStorage.setItem('storage_asked','1')",
	}, sessionId)
	await send("Page.navigate", {url: "http://127.0.0.1:8123/assets/web/index.html"}, sessionId)
	await sleep(4500)
	/* 先造点数据: 一条目标 + 一条长期记忆, 这样三份列表都有内容可断言 */
	await evalJs(`(async () => {
		const time = new Date(2026, 8, 12, 12).getTime()
		const s = JSON.stringify({schemaVersion: 2, blocks: [{
			id:"blk-1-2", topic:"天气和考试", fromTs:time, toTs:time, createdAt:time,
			msgCount:25, itemIds:["t2","note0","note1","note2","note3"], summary:"旧块缓存不应直接展示",
		}], memories: [
			{id:"t1", content:"考雅思 7 分", type:"project", importance:0.8, confidence:0.9, createdAt:Date.now(), updatedAt:Date.now(), lastAccessedAt:0, accessCount:0, tags:["goal"], decayDays:null},
			{id:"t2", content:"我喜欢下雨天", type:"preference", importance:0.7, confidence:0.9, createdAt:Date.now(), updatedAt:Date.now(), lastAccessedAt:0, accessCount:0, tags:[], decayDays:90, sourceKind:"manual"},
			...["周六考口语", "雨声有助专注", "考前练习听力", "下午去自习室"].map((content, i) => ({
				id:"note"+i, content, type:"fact", importance:0.7, confidence:1, createdAt:time,
				updatedAt:time, lastAccessedAt:0, accessCount:0, tags:[], decayDays:null, sourceKind:"manual",
			})),
			{id:"t3", content:"我喜欢晴天", type:"preference", importance:0.7, confidence:0.9, createdAt:time-5*86400000, updatedAt:Date.now(), lastAccessedAt:0, accessCount:0, tags:[], decayDays:90, sourceKind:"rule", sourceMessages:[{id:"missing-source"}]}
		], summaries: [{id:"sum-1-2", content:"聊了天气和考试。", createdAt:Date.now(), fromTs:time, toTs:time, msgCount:25, tokenCount:10},
			...["第一次做手冲咖啡", "晚饭后的散步", "准备周末的书单"].map((content, i) => ({
				id:"archive-"+i, content, fromTs:time-(i+35)*86400000, toTs:time-(i+35)*86400000,
				createdAt:time, msgCount:12, tokenCount:8,
			})),
			{id:"older-weather", content:"天气和考试。上次聊过考前准备。", createdAt:time-60*86400000,
				fromTs:time-60*86400000, toTs:time-60*86400000, msgCount:2, tokenCount:8},
			{id:"legacy-summary", content:"没有日期的咖啡回忆", createdAt:Date.now(), msgCount:12, tokenCount:8}], summarizedMsgCount:25, tombstones:[], meta:[]});
		window.NoriChat.writeFile("memory.json", s);
	})()`)
	await sleep(300)

	/* 打开设置 (v2.4.0 起默认落在「基础设置」tab) */
	await evalJs(`[...document.querySelectorAll(".fab")].find(x => /设置/.test(x.textContent))?.click()`)
	await sleep(900)
	const lv1 = await evalJs(`(() => {
		const sheet = document.querySelector(".sheet")
		if (!sheet) return {err: "没有 .sheet"}
		const txt = sheet.innerText || ""
		// 用可靠选择器判断"裸露的列表还在不在": 总结条目 .mem-summary / 目标的添加框 .goal-add /
		// 记忆条目 .mem-item —— 不要用 innerText 搜词, 因为入口按钮的文字里就写着"历史总结"。
		return {
			hasTitle: txt.includes("记忆系统"),
			goalItems: sheet.querySelectorAll(".goal-add").length,
			summaryItems: sheet.querySelectorAll(".mem-summary").length,
			memItems: sheet.querySelectorAll(".mem-item").length,
			hasEnter: !!([...sheet.querySelectorAll("button")].find(b => /记忆库/.test(b.textContent))),
			enterText: ([...sheet.querySelectorAll("button")].find(b => /记忆库/.test(b.textContent)) || {}).textContent || "",
			hasTrimToggle: txt.includes("摘要后自动裁剪旧聊天记录"),
			hasLlmToggle: txt.includes("用 AI 提取与整理记忆"),
			hasRecallToggle: txt.includes("用 AI 语义召回记忆"),
			hasPrune: txt.includes("清理低频记忆"),
			hasClear: txt.includes("清空全部记忆"),
			hasExport: !!([...sheet.querySelectorAll("button")].find(b => b.textContent.trim() === "导出")),
			panelTitle: (document.querySelector(".sheet-title, .panel-title") || {}).textContent || "",
		}
	})()`)
	console.log(`   一级页(基础设置): ${JSON.stringify(lv1)}`)
	check("一级页不再裸露「陪着你的事（目标）」区块 (无 .goal-add)", lv1.goalItems === 0, JSON.stringify(lv1))
	check("一级页不再裸露「历史总结」列表 (无 .mem-summary)", lv1.summaryItems === 0, JSON.stringify(lv1))
	check("一级页不再裸露长期记忆列表 (无 .mem-item)", lv1.memItems === 0, JSON.stringify(lv1))
	check("一级页有「记忆库」入口按钮", lv1.hasEnter === true, JSON.stringify(lv1))
	check("入口按钮带上条数", /\d+\s*条/.test(lv1.enterText), lv1.enterText)

	/* v2.4.0: 记忆设置开关/操作按钮搬进了「进阶设置 → 记忆与互动」折叠区。
	 * 断言它们**还在设置里** (别跟着列表一起搬进记忆库页), 位置变更是允许的。 */
	await evalJs(`[...document.querySelectorAll(".settings-tabs [role=tab]")].find(x => /进阶/.test(x.textContent))?.click()`)
	await sleep(450)
	await evalJs(`(() => { const d = document.querySelector("#settings-memory"); if (d && !d.open) d.querySelector("summary")?.click(); return !!d })()`)
	await sleep(300)
	const adv = await evalJs(`(() => {
		const sheet = document.querySelector(".sheet")
		const sec = document.querySelector("#settings-memory")
		const txt = sec ? sec.innerText : ""
		return {
			hasTrimToggle: txt.includes("摘要后自动裁剪旧聊天记录"),
			hasLlmToggle: txt.includes("用 AI 提取与整理记忆"),
			hasRecallToggle: txt.includes("用 AI 语义召回记忆"),
			hasPrune: txt.includes("清理低频记忆"),
			hasClear: txt.includes("清空全部记忆"),
			hasExport: !!(sec && [...sec.querySelectorAll("button")].find(b => b.textContent.trim() === "导出")),
		}
	})()`)
	console.log(`   进阶设置·记忆与互动: ${JSON.stringify(adv)}`)
	check("设置里保留了记忆设置开关 (裁剪/AI 提取/AI 召回)", adv.hasTrimToggle && adv.hasLlmToggle && adv.hasRecallToggle, JSON.stringify(adv))
	check("设置里保留了记忆操作按钮 (清理/清空/导出)", adv.hasPrune && adv.hasClear && adv.hasExport, JSON.stringify(adv))

	/* 点入口 → 二级记忆库。
	 * v2.4.0: 基础设置页的「打开记忆库 · N 条」是**直接入口** (一下即进);
	 * 进阶页的旧入口仍带"害羞拦门"(三下), 由 e2e-mem-gate 单独覆盖。 */
	const tapEnterOnce = async () => {
		const r = await evalJs(`(() => {
			const t = [...document.querySelectorAll(".settings-tabs [role=tab]")].find(x => /基础设置/.test(x.textContent))
			if (t && t.getAttribute("aria-selected") !== "true") t.click()
			return !!t
		})()`)
		await sleep(350)
		const startingScroll = await evalJs(`(() => {
			const b = [...document.querySelectorAll(".sheet button")].find(x => /打开记忆库/.test(x.textContent))
			if (!b) return null
			const body = document.querySelector(".sheet-body")
			body.scrollTop = body.scrollHeight
			const top = body.scrollTop
			b.click()
			return top
		})()`)
		if (startingScroll === null) throw new Error("入口按钮不在了")
		await sleep(650)
		return startingScroll
	}
	const settingsScroll = await tapEnterOnce()
	await sleep(700)
	const opening = await evalJs(`(() => {
		const body = document.querySelector(".sheet-body")
		const bounds = body.getBoundingClientRect()
		const isVisible = element => {
			const rect = element.getBoundingClientRect()
			return rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1
		}
		return {top: body.scrollTop, tabs: isVisible(body.querySelector(".mem-navigation")), search: isVisible(body.querySelector(".sea-search"))}
	})()`)
	check("从已向下滚动的设置进入时，导航和搜索立即可见", settingsScroll > 0 && opening.top === 0 && opening.tabs && opening.search,
		JSON.stringify({settingsScroll, opening}))
	const changeView = async key => {
		await evalJs(`document.querySelector('[data-memory-view="${key}"]').click()`)
	}
	if (process.env.NORI_SEA_PREVIEW) {
		const landscape = process.env.NORI_SEA_PREVIEW_LANDSCAPE === "1"
		const waitForLayout = () => evalJs("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
		try {
			if (landscape) {
				await send("Emulation.setDeviceMetricsOverride", {width: 1280, height: 880, deviceScaleFactor: 1, mobile: false}, sessionId)
				await waitForLayout()
			}
			const clip = await evalJs(`(() => {
				const {x, y, width, height} = document.querySelector(".sheet").getBoundingClientRect()
				return {x, y, width, height, scale: 1}
			})()`)
			const shot = await send("Page.captureScreenshot", {format: "png", clip}, sessionId)
			writeFileSync(process.env.NORI_SEA_PREVIEW, Buffer.from(shot.data, "base64"))
		} finally {
			if (landscape) {
				await send("Emulation.setDeviceMetricsOverride", mobileViewport, sessionId)
				await waitForLayout()
			}
		}
	}
	const dragStart = await evalJs(`(() => {
		const plot = document.querySelector('.star-plot')
		plot.scrollIntoView({block: 'center', behavior: 'instant'})
		const star = plot.querySelector('.star-node')
		const rect = star.querySelector('.star-target').getBoundingClientRect()
		const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
		const curves = [...plot.querySelectorAll('.constellation')].map(path => path.getAttribute('d'))
		return {x, y, left: star.style.left, depth: star.style.zIndex, hittable: star.contains(document.elementFromPoint(x, y)),
			curves: curves.length, cubic: curves.every(path => path.includes(' C ')), path: curves[0]}
	})()`)
	await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 1}, sessionId)
	await send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: dragStart.x, y: dragStart.y, id: 1}]}, sessionId)
	await send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x: dragStart.x + 27, y: dragStart.y + 17, id: 1}]}, sessionId)
	const midDrag = await evalJs(`(() => {
		const star = document.querySelector('.star-node')
		return {left: star.style.left, depth: star.style.zIndex}
	})()`)
	await send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x: dragStart.x + 63, y: dragStart.y + 38, id: 1}]}, sessionId)
	await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}, sessionId)
	const afterDrag = await evalJs(`(() => {
		const star = document.querySelector('.star-node')
		return {left: star.style.left, depth: star.style.zIndex, nested: !!document.querySelector('.sea-back'),
			path: document.querySelector('.constellation')?.getAttribute('d')}
	})()`)
	check("手指连续拖动会改变星点位置和深度，松手不误开主题", dragStart.hittable && midDrag.left !== dragStart.left && afterDrag.left !== midDrag.left
		&& [midDrag.depth, afterDrag.depth].some(depth => depth !== dragStart.depth) && !afterDrag.nested, JSON.stringify({dragStart, midDrag, afterDrag}))
	check("旧版 S 形曲线随星点移动", dragStart.curves === 5 && dragStart.cubic && afterDrag.path !== dragStart.path, JSON.stringify(dragStart))
	const sea = await evalJs(`(async () => {
		const chart = document.querySelector('.memory-sea')
		const stars = kind => [...chart.querySelectorAll('.star-node[data-kind="' + kind + '"]')].filter(node => node.getClientRects().length)
		const click = async node => { node.click(); await Promise.resolve() }
		const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
		const initial = stars('topic').length
		const unified = !chart.querySelector('select') && stars('topic').some(node => node.textContent.includes('第一次做手冲咖啡'))
			&& stars('topic').some(node => node.textContent.includes('没有日期的咖啡回忆'))
		await click(stars('topic').find(node => node.textContent.includes('我喜欢晴天')))
		const isolated = stars('memory').length === 1 && stars('summary').length === 0 && !chart.querySelector('.relation')
		await click(chart.querySelector('.sea-back'))
		const returned = stars('topic').length === initial && stars('topic')[0].style.left === ${JSON.stringify(afterDrag.left)}
		await click(stars('topic').find(node => node.textContent.includes('天气和考试')))
		const linked = stars('summary').length === 2 && stars('memory').length === 5 && chart.querySelectorAll('.relation').length === 5
		await click(stars('memory').find(node => node.textContent.includes('下午去自习室')))
		const memory = chart.querySelector('dialog')
		const drilled = memory.open && memory.querySelector('.mem-text')?.textContent.includes('下午去自习室')
		memory.close()
		await nextFrame()
		await click(stars('summary')[0])
		const detail = chart.querySelector('dialog')
		const paired = detail.open && detail.innerText.includes('聊了天气和考试') && detail.innerText.includes('我喜欢下雨天') && !detail.innerText.includes('旧块缓存')
		detail.close()
		await nextFrame()
		await click(chart.querySelector('.sea-back'))
		await click(stars('topic').find(node => node.textContent.includes('没有日期的咖啡回忆')))
		const unknown = stars('summary').length === 1 && stars('memory').length === 0
		const input = chart.querySelector('input[type=search]')
		input.value = '天'
		input.dispatchEvent(new Event('input'))
		await Promise.resolve()
		return {initial, unified, linked, isolated, drilled, paired, returned, unknown, matched: [...chart.querySelectorAll('.sea-result')].map(button => button.innerText).join(' ')}
	})()`)
	check("跨月与未知日期的主题在同一张图上，返回后保留旋转角度", sea.initial === 6 && sea.unified && sea.returned, JSON.stringify(sea))
	check("第二层的记忆星打开原记忆，未归组记忆仍可独立浏览", sea.linked && sea.drilled && sea.isolated, JSON.stringify(sea))
	check("总结星展示对应总结和真实成员，包括未知日期的旧总结", sea.paired && sea.unknown, JSON.stringify(sea))
	check("搜索跨月份同时命中长期记忆和总结", sea.matched.includes("我喜欢下雨天") && sea.matched.includes("聊了天气和考试"), sea.matched)
	await changeView('list')
	const lv2 = await evalJs(`(() => {
		const sheet = document.querySelector(".sheet")
		if (!sheet) return {err: "没有 .sheet"}
		const txt = sheet.innerText || ""
		// 总结内容在 <details> 里默认折叠 ⇒ 断言"条目存在 + 展开后内容正确", 而不是直接搜 innerText
		const d = [...sheet.querySelectorAll(".mem-summary")].find(node => node.textContent.includes("聊了天气和考试"))
		if (d) d.open = true
		const opened = d ? (d.querySelector(".mem-summary-content") || {}).innerText || "" : ""
		return {
			goalItems: sheet.querySelectorAll(".goal-add").length,
			goalContent: txt.includes("考雅思 7 分"),
			summaryItems: sheet.querySelectorAll(".mem-summary").length,
			summaryContent: (d ? ((d.querySelector(".mem-summary-content") || {}).innerText || "") : "") !== "" || opened !== "",
			summaryText: opened,
			hasLongTermLabel: txt.includes("长期记忆"),
			memContent: txt.includes("我喜欢下雨天"),
			memItems: sheet.querySelectorAll(".mem-item").length,
			hasSearch: !!sheet.querySelector(".mem-search-input"),
			hasFilter: !!sheet.querySelector(".mem-search-sel"),
		}
	})()`)
	console.log(`   二级页: ${JSON.stringify(lv2)}`)
	check("二级页有「陪着你的事（目标）」且显示目标内容", lv2.goalItems === 1 && lv2.goalContent === true, JSON.stringify(lv2))
	check("二级页有「历史总结」条目且展开后内容正确", lv2.summaryItems === 6 && lv2.summaryText.includes("聊了天气和考试"), JSON.stringify(lv2))
	check("二级页有「长期记忆」且显示记忆内容", lv2.hasLongTermLabel === true && lv2.memContent === true, JSON.stringify(lv2))
	check("二级页保留搜索与类型筛选", lv2.hasSearch && lv2.hasFilter, JSON.stringify(lv2))

	/* 从其它面板进入也要能到二级页 (panel 切换不能互相抵消) */
	await evalJs(`document.querySelector(".sheet-mask")?.click()`)
	await sleep(500)
	await evalJs(`[...document.querySelectorAll(".fab")].find(x => /日记/.test(x.textContent))?.click()`)
	await sleep(700)
	await evalJs(`document.querySelector(".sheet-mask")?.click()`)
	await sleep(500)
	await evalJs(`[...document.querySelectorAll(".fab")].find(x => /设置/.test(x.textContent))?.click()`)
	await sleep(800)
	await tapEnterOnce()          // 基础设置页的直接入口, 一下即进
	await sleep(700)
	await changeView("list")
	const lv2b = await evalJs(`(() => { const t = (document.querySelector(".sheet")||{}).innerText || ""; return {hasGoal: t.includes("陪着你的事"), hasSummary: t.includes("历史总结")} })()`)
	check("从其它面板切换后仍能进入二级记忆库页", lv2b.hasGoal === true && lv2b.hasSummary === true, JSON.stringify(lv2b))

	const profileToggle = await evalJs(`(async () => {
		const section = document.querySelector('.mem-profile')
		section.open = true
		const input = section.querySelector('input[type=checkbox]')
		const bridge = window.NoriChat
		const persisted = () => JSON.parse(bridge.readFile('settings.json') || '{}').memoryProfileInChat
		const initiallyOff = !input.checked && persisted() !== true
		input.click()
		await Promise.resolve()
		const enabled = input.checked && persisted() === true
		const writeFile = bridge.writeFile
		bridge.writeFile = (name, text) => name === 'settings.json' ? 'err:fixture' : writeFile.call(bridge, name, text)
		let rolledBack
		try {
			input.click()
			await Promise.resolve()
			rolledBack = input.checked && persisted() === true
		} finally {
			bridge.writeFile = writeFile
		}
		input.click()
		await Promise.resolve()
		return {initiallyOff, enabled, rolledBack, disabled: !input.checked && persisted() === false}
	})()`)
	check('Profile opt-in starts off and persists both changes', profileToggle.initiallyOff && profileToggle.enabled && profileToggle.disabled, JSON.stringify(profileToggle))
	check('Failed opt-out restores the checkbox to the saved setting', profileToggle.rolledBack, JSON.stringify(profileToggle))

	const profile = await evalJs(`(() => {
		const section = document.querySelector(".mem-profile")
		if (!section) return {}
		section.open = true
		section.querySelector('[data-profile-id="t2"] button')?.click()
		const source = document.getElementById("memory-source-t2")
		const preference = source?.open && document.activeElement === source?.querySelector("summary")
		section.querySelector('[data-profile-id="t1"] button')?.click()
		const goal = document.getElementById("memory-source-t1")
		return {text: section.innerText, preference, goal: goal?.open && document.activeElement === goal?.querySelector("summary")}
	})()`)
	check("画像显示有来源的偏好和进行中的目标，并说明适用范围", profile.text?.includes("Nori 记得的你（2）") &&
		profile.text.includes("我喜欢下雨天") && profile.text.includes("个人偏好 · 相关时回顾 · 手动修订") &&
		profile.text.includes("进行中的目标 · 手动设置") && !profile.text.includes("我喜欢晴天"), JSON.stringify(profile))
	check("查看原记忆打开并聚焦偏好和目标的原条目", profile.preference && profile.goal, JSON.stringify(profile))
	await evalJs(`(async () => {
		const source = document.getElementById("memory-source-t2")
		;[...source.querySelectorAll("button")].find(button => button.textContent === "现在变了").click()
		await Promise.resolve()
		const input = source.querySelector("input")
		input.value = "我喜欢阴天"
		input.dispatchEvent(new Event("input", {bubbles: true}))
		source.querySelector("form").requestSubmit()
	})()`)
	await sleep(250)
	const profileText = () => evalJs(`document.querySelector(".mem-profile").innerText`)
	const revised = await profileText()
	check("在原条目改口后，画像只保留新说法", revised.includes("我喜欢阴天") && !revised.includes("我喜欢下雨天"), revised)
	await evalJs(`(() => {
		const entry = [...document.querySelectorAll(".mem-profile .mem-item")].find(row => row.textContent.includes("我喜欢阴天")).querySelector("button")
		entry.click()
		const row = document.activeElement.closest(".mem-item")
		;[...row.querySelectorAll("button")].find(button => button.textContent === "收起").click()
	})()`)
	await sleep(250)
	const faded = await profileText()
	check("收起原记忆后，画像移除该条目", faded.includes("Nori 记得的你（1）") && !faded.includes("我喜欢阴天"), faded)
	await changeView("manage")
	await evalJs(`document.querySelector(".mem-faded button").click()`)
	await changeView("list")
	await evalJs(`document.querySelector(".mem-profile").open = true`)
	await sleep(250)
	const restored = await profileText()
	check("留下原记忆后，画像重新展示该条目", restored.includes("我喜欢阴天"), restored)
	await evalJs(`(() => {
		;[...document.querySelectorAll(".mem-profile .mem-item")].find(row => row.textContent.includes("我喜欢阴天")).querySelector("button").click()
		const source = document.activeElement.closest("details")
		const confirm = window.confirm
		try {
			window.confirm = () => true
			source.querySelector(".danger").click()
		} finally {
			window.confirm = confirm
		}
	})()`)
	await sleep(250)
	const deleted = await profileText()
	check("删除原记忆后，画像不再展示该条目", deleted.includes("Nori 记得的你（1）") && !deleted.includes("我喜欢阴天"), deleted)

	const settingsSeed = Buffer.from(JSON.stringify({apiKey: "test-key", model: "test-model"})).toString("base64url")
	await send("Page.navigate", {url: `http://127.0.0.1:8123/assets/web/index.html?seed=${settingsSeed}`}, sessionId)
	await sleep(3500)
	await evalJs(`(() => {
		const base = Date.now() - 60000
		const messages = [
			{id: 'repair-user', ts: base, role: 'user', content: '我改为周日上线网站。'},
			{id: 'repair-assistant', ts: base + 1, role: 'assistant', content: '建议先检查预览页。'},
		]
		const old = {id: 'sum-' + base + '-' + (base + 1), createdAt: base + 2, content: '用户原话：我改为周日上线网站。', msgCount: 2, tokenCount: 2}
		window.NoriChat.writeFile('chat.json', JSON.stringify(messages))
		window.NoriChat.writeFile('memory.json', JSON.stringify({schemaVersion: 2, memories: [], summaries: [
			old, {...old, id: 'sum-' + (base - 10) + '-' + (base - 9)},
		], summarizedMsgCount: 2}))
		window.NoriChat.chat = (_url, _key, _model, payload) => {
			const prompt = JSON.parse(payload)[0].content
			const isRepair = prompt.startsWith('只重新撰写这段对话的历史总结。')
			if (isRepair) window.__summaryRepairPrompt = prompt
			window.__noriChatRes(JSON.stringify(isRepair ? {ok: true, content: '[1,2] 用户把网站发布时间改到了周日，Nori 提议先浏览预览页面。'} : {ok: false, message: 'fixture: only summary repair'}))
		}
		window.dispatchEvent(new Event('nori-app-resume'))
		;[...document.querySelectorAll('.fab')].find(button => /设置/.test(button.textContent)).click()
	})()`)
	await tapEnterOnce()
	await changeView("list")
	const repairBefore = await evalJs(`(() => {
		const rows = [...document.querySelectorAll('.mem-summary')]
		for (const row of rows) row.open = true
		const repair = rows.map(row => row.querySelector('button')).filter(Boolean)
		repair[0]?.click()
		return {available: repair.length, missing: rows.some(row => row.innerText.includes('原对话不完整'))}
	})()`)
	await sleep(250)
	const repaired = await evalJs(`(() => {
		const state = JSON.parse(window.NoriChat.readFile('memory.json'))
		return {text: document.querySelector('.sheet').innerText, prompt: window.__summaryRepairPrompt,
			saved: state.summaries.some(summary => summary.evidence?.ids?.includes('repair-user')), cursor: state.summarizedMsgCount}
	})()`)
	check("旧总结只在原对话齐全时提供重新整理入口", repairBefore.available === 1 && repairBefore.missing, JSON.stringify(repairBefore))
	check("重整后展示并保存带来源的自然摘要，游标不变", repaired.text.includes("用户把网站发布时间改到了周日，Nori 提议先浏览预览页面。") &&
		repaired.prompt?.includes("先检查预览页") && repaired.saved && repaired.cursor === 2, JSON.stringify(repaired))

	await evalJs(`(() => {
		const bridge = window.NoriChat
		const existing = JSON.parse(bridge.readFile('chat.json'))
		const messages = Array.isArray(existing) ? existing : existing.msgs
		const extra = [
			{role: 'user', content: '我想把阳台花盆挪到阴凉处。我喜欢种花。'},
			{role: 'assistant', content: '可以先观察叶片状态。'},
			...Array.from({length: 20}, () => ({role: 'assistant', content: '建议把常用花具分类。'})),
		].map((message, index) => ({...message, ts: Date.now() + index, id: 'manual-source-' + index}))
		bridge.writeFile('chat.json', JSON.stringify([...messages, ...extra]))
		window.__organizeCalls = 0
		bridge.chat = (_url, _key, _model, payload) => {
			const [system, request] = JSON.parse(payload)
			const prompt = system.content
			if (!prompt.includes('---对话历史---')) return window.__noriChatRes(JSON.stringify({ok: false, message: 'fixture: only summary'}))
			const calls = ++window.__organizeCalls
			let content = '[99] 用户打算给阳台花盆找个阴凉处。'
			if (calls === 2) content = ['用户打算给阳台花盆找个阴凉处，Nori 建议先看看叶子。', '===MEM===',
				JSON.stringify({items: [{content: '我喜欢种花', type: 'preference', importance: .9}]})].join('\\n')
			if (calls === 3) {
				window.__structuredRetry = prompt.includes('"refs"') && request?.role === 'user'
				content = JSON.stringify({summary: [{refs: [1, 2], text: '用户决定周六挪动阳台花盆。Nori 建议先看看叶子。'}]})
			}
			if (calls === 4) content = ['[1,2] 用户想给阳台花盆找个阴凉处，Nori 建议先看看叶子。', '===MEM===', '{"items":[]}'].join('\\n')
			if (calls === 8) content = ['[1] Nori 提议分门别类收纳养花的工具。', '===MEM===', '{"items":[]}'].join('\\n')
			window.__noriChatRes(JSON.stringify({ok: true, content}))
		}
		window.dispatchEvent(new Event('nori-app-resume'))
	})()`)
	await evalJs(`document.querySelector(".sheet-mask").click()`)
	await sleep(300)
	await evalJs(`[...document.querySelectorAll(".fab")].find(button => /设置/.test(button.textContent)).click()`)
	await tapEnterOnce()
	await changeView("list")
	const immediatelyOrganize = async (label = "立即整理") => {
		await evalJs(`[...document.querySelectorAll(".mem-pending button")].find(button => button.textContent === ${JSON.stringify(label)}).click()`)
		for (let attempt = 0; attempt < 20; attempt++) {
			const status = await evalJs(`document.querySelector(".mem-org-msg")?.innerText`)
			if (status) return status
			await sleep(50)
		}
		throw new Error("立即整理未显示反馈")
	}
	const rejected = await immediatelyOrganize()
	const afterRejection = await evalJs(`(() => {
		const memory = JSON.parse(window.NoriChat.readFile('memory.json'))
		return {cursor: memory.summarizedMsgCount, chat: window.NoriChat.readFile('chat.json')}
	})()`)
	check("立即整理指出超范围引用并保留聊天原文和游标", rejected.includes("编号超出") &&
		afterRejection.cursor === 2 && afterRejection.chat.includes("我想把阳台花盆挪到阴凉处"), rejected)
	const partial = await immediatelyOrganize()
	const manualState = () => evalJs(`(() => {
		const memory = JSON.parse(window.NoriChat.readFile('memory.json'))
		const summary = memory.summaries.find(summary => summary.evidence?.ids?.includes('manual-source-1'))
		return {calls: window.__organizeCalls, retried: window.__structuredRetry, cursor: memory.summarizedMsgCount,
			summary: summary?.content, partial: summary?.partial, memories: memory.memories.filter(item => item.content === '我喜欢种花').length}
	})()`)
	const retained = await manualState()
	check("立即整理保留能核对的摘要及长期记忆，同时保留原文游标", partial.includes("部分完成") && retained.calls === 3 &&
		retained.retried && retained.cursor === 2 && retained.partial === true && retained.summary === "Nori 建议先看看叶子。" && retained.memories === 1,
		JSON.stringify({partial, retained}))
	const saved = await immediatelyOrganize()
	const manual = await manualState()
	check("完整整理后替换同批摘要并推进游标，长期记忆不重复", saved.includes("已整理") && manual.calls === 4 &&
		manual.cursor === 4 && !manual.partial && manual.summary?.includes("阳台花盆") && manual.memories === 1, JSON.stringify({saved, manual}))

	await evalJs(`(() => {
		const bridge = window.NoriChat
		const existing = JSON.parse(bridge.readFile('chat.json'))
		const messages = Array.isArray(existing) ? existing : existing.msgs
		const after = Math.max(...messages.map(message => message.ts || 0)) + 100
		bridge.writeFile('chat.json', JSON.stringify([...messages, ...Array.from({length: 8}, (_, index) =>
			({role: 'assistant', content: '后续对话', id: 'after-failure-' + index, ts: after + index}))]))
		window.dispatchEvent(new Event('nori-app-resume'))
		document.querySelector('.sheet-mask').click()
	})()`)
	await sleep(300)
	await evalJs(`[...document.querySelectorAll(".fab")].find(button => /设置/.test(button.textContent)).click()`)
	await tapEnterOnce()
	await changeView("list")
	for (let attempt = 0; attempt < 3; attempt++) await immediatelyOrganize()
	const deferred = await evalJs(`(() => {
		const memory = JSON.parse(window.NoriChat.readFile('memory.json'))
		return {text: document.querySelector('.mem-pending').innerText, cursor: memory.summarizedMsgCount,
			original: window.NoriChat.readFile('chat.json').includes('建议把常用花具分类。')}
	})()`)
	check("失败批次进入独立重试入口，原文和裁剪位置保留", deferred.text.includes("1 批待重试") && deferred.cursor === 4 && deferred.original, JSON.stringify(deferred))
	const resumed = await immediatelyOrganize("重试最早一批")
	const resumedState = await evalJs(`(() => {
		const memory = JSON.parse(window.NoriChat.readFile('memory.json'))
		return {cursor: memory.summarizedMsgCount, visible: document.querySelector('.mem-pending').innerText}
	})()`)
	check("重试按钮从原批次恢复整理进度", resumed.includes("已整理") && resumedState.cursor === 12 && !resumedState.visible.includes("待重试"),
		JSON.stringify({resumed, resumedState}))

	check("全程无未捕获 JS 异常", jsErrors.length === 0, JSON.stringify(jsErrors.slice(0, 3)))

	const failed = results.filter(r => !r.cond)
	console.log(`\n${results.length - failed.length}/${results.length} passed`)
	if (failed.length) { process.exitCode = 1; console.log("FAILED:", failed.map(f => f.name).join(" | ")) }
} catch (e) {
	console.error("探针异常:", e?.message || e)
	process.exitCode = 2
} finally {
	try { ws?.close() } catch { /* 忽略 */ }
	edge.kill()
	await sleep(300)
	try { rmSync(profile, {recursive: true, force: true}) } catch { /* 忽略 */ }
}

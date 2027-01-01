import {DeviceFailure, requireCondition} from "./android-device.mjs"

// Each page function is serialized independently. Return only fixed state codes and counts.
function appReady() {
	return location.origin === "https://appassets.androidplatform.net" && location.pathname === "/assets/web/index.html" &&
		!document.hidden && !window.__noriAppPaused && !!document.querySelector(".stage-root") &&
		typeof window.NoriFeed?.request === "function" && typeof window.NoriFeed?.cancel === "function" &&
		typeof window.NoriChat?.readUsage === "function" && typeof window.NoriResources?.request === "function" &&
		typeof window.NoriTransfer?.choose === "function"
}

function startup(reuse) {
	const shown = selector => !!document.querySelector(selector)?.getClientRects().length
	if (shown(".intro-mask")) return shown(".intro-skip") && shown(".intro-next") && "intro"
	if (!reuse) return false
	if (shown(".settings-shell")) return "settings"
	if (shown(".radio-page")) return "radio"
	if (!shown(".side-rail-handle") && !shown(".dock")) return false
	// App schedules its first-run dialog 1.6 s after mounting. On repeat launches the
	// home controls are also present, so don't click through a still-pending dialog.
	const ready = performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd
	return document.readyState === "complete" && performance.now() - (ready || 0) >= 1950 && "home"
}

function safeToCapture() {
	if (document.hidden || window.__noriAppPaused || document.querySelector("dialog[open]")) return false
	if (document.querySelector(".secret-field button[aria-pressed=true], .status-job, .settings-tools .results")) return false
	// Check emptiness in-place, never read settings, storage, conversation records or log field values.
	return ![...document.querySelectorAll("input[type=password], .secret-field input")].some(input => input.value.length > 0)
}

function control(selector, label, press) {
	const items = [...document.querySelectorAll(selector)].filter(el =>
		el.getClientRects().length && getComputedStyle(el).visibility === "visible" &&
		(!label || el.textContent.trim() === label))
	if (items.length > 1) return "ambiguous"
	const item = items[0]
	if (!item || item.matches(":disabled") || document.hidden || window.__noriAppPaused) return false
	const body = item.closest(".sheet-body")
	if (body && !item.closest(".settings-tabs")) {
		const top = body.querySelector(".settings-tabs")?.getBoundingClientRect().bottom ?? body.getBoundingClientRect().top
		const bottom = body.getBoundingClientRect().bottom
		const rect = item.getBoundingClientRect()
		if (rect.top < top || rect.bottom > bottom) body.scrollTop += rect.top - top - 4
	} else item.scrollIntoView({block: "nearest", inline: "nearest"})
	const box = item.getBoundingClientRect()
	const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
	if (!hit || !item.contains(hit)) return false
	if (press) item.click()
	return "ready"
}

function radioState() {
	const root = document.querySelector(".radio-page")
	const feed = root?.querySelector(".newsroom")
	const summary = feed?.querySelector(".sources[open] > summary")
	const refresh = feed?.querySelector(".channels .sync")
	if (!summary || !refresh || refresh.disabled || !root.querySelector(".browse[aria-current=page]")) return false
	const rows = [...feed.querySelectorAll(".source-state[data-channel]")]
	if (!["tech", "music", "godot", "v2ex", "sspai"].every(key => rows.some(row => row.dataset.channel === key))) return false
	if (rows.some(row => !row.querySelector("b") || !row.querySelector("span")?.textContent.trim() ||
		row.querySelector("span").textContent.includes("正在更新"))) return false
	const result = /^来源状态\s*·\s*(\d+)\s*(个栏目|项未更新)$/.exec(summary.textContent.trim())
	if (!result) return false
	const count = Number(result[1])
	if (count < 1 || count > rows.length || (result[2] === "个栏目" && count !== rows.length)) return false
	if (result[2] === "个栏目") {
		const cards = [...feed.querySelectorAll(".feed-card")].map(card => card.textContent)
		if (!["测试样本 · 科技", "测试样本 · 音乐", "Godot · smoke-test", "测试样本 · 周末的项目", "测试样本 · 离线文章"]
			.every(title => cards.some(text => text.includes(title)))) return false
	}
	if (root.getAnimations?.().some(a => a.playState === "running")) return false
	const box = summary.getBoundingClientRect()
	if (box.top < 0 || rows[0].getBoundingClientRect().bottom > innerHeight) {
		summary.scrollIntoView({block: "start"})
		return false
	}
	if (!summary.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) return false
	return result[2] === "项未更新" ? {unavailable: count} : {reportedChannels: count}
}

// Check only the current refresh so cached cards and yesterday's counters
// cannot produce a pass when the native transport stops working.
function feedAttempts(previous) {
	const {rows, incomplete} = JSON.parse(window.NoriChat.readUsage(0, 0))
	if (incomplete || !Array.isArray(rows)) return false
	if (previous === undefined) return rows[0]?.id ?? 0
	const fresh = rows.filter(row => row.id > previous && row.kind === "feed")
	const complete = ["tech", "music", "godot", "v2ex", "sspai"].every(key =>
		fresh.some(row => row.plan === key && row.state === "done" && row.bytes > 0))
	return complete && fresh.every(row => row.state === "done") && fresh.length
}

function centerReady(key, label) {
	const tools = document.querySelector(".settings-shell .settings-tools")
	const body = tools?.closest(".sheet-body")
	const tab = tools?.querySelector(".shortcuts button[aria-expanded=true]")
	const center = tools?.querySelector(".center")
	if (!body || !center || tab?.textContent.trim() !== label || !center.querySelector(".back")) return false
	if (body.closest(".sheet-mask")?.classList.contains("sheet-enter-active")) return false
	let anchor
	if (key === "data") {
		const panel = center.querySelector('.data-center[aria-label="我的数据"]')
		if (!panel?.querySelector("fieldset:not([disabled]) .data-row") || panel.querySelector("[role=status]")?.textContent.trim()) return false
		anchor = panel.querySelector("fieldset button")
		if (anchor?.textContent.trim() !== "重新盘点") return false
	} else if (key === "usage") {
		const panel = center.querySelector('.usage[aria-label="API 用量"]')
		if (!panel?.querySelector("p:not([role])") || panel.querySelector("[role=status]")?.textContent.trim()) return false
		anchor = panel.querySelector("header strong")
		if (anchor?.textContent.trim() !== "用量") return false
		if (!/本月文字与视觉请求 0 次/.test(panel.textContent)) return false
		const attempts = Number(/取材 · (\d+) 次/.exec(panel.textContent)?.[1])
		if (!(attempts >= 5)) return false
	} else {
		const panel = center.querySelector('.resources[aria-label="资源管理"]')
		if (panel?.querySelectorAll("h4").length !== 2 || panel.querySelector("[role=status]")) return false
		anchor = panel.querySelector(".commands button")
		if (anchor?.textContent.trim() !== "检查本机" || anchor.disabled) return false
	}
	// The settings tabs stick inside a nested scroller. Prefer the whole panel on
	// portrait displays, or its identifying control on a short landscape display.
	const top = body.querySelector(".settings-tabs").getBoundingClientRect().bottom + 4
	const bottom = body.getBoundingClientRect().bottom
	const box = anchor.getBoundingClientRect()
	const start = center.getBoundingClientRect().top
	const target = box.bottom - start + 8 <= bottom - top ? start : box.top
	const previous = body.scrollTop
	if (Math.abs(target - top) > 1) body.scrollTop += target - top
	if (body.scrollTop !== previous) return false
	if (!box.width || !box.height || box.top < top - 2 || box.bottom > bottom + 1) return false
	return anchor.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
}

export function webviewJourney(page, save, reuse = false) {
	async function find(selector, label = "", press = false) {
		const result = await page.waitFor(control, "expected-app-controls-unavailable", 15000, selector, label, press)
		requireCondition(result === "ready", "ambiguous-control")
	}
	const click = (selector, label) => find(selector, label, true)
	async function menu(label) {
		if (await page.evaluate(() => !!document.querySelector(".side-rail-handle[aria-expanded=false]")?.getClientRects().length)) {
			await click(".side-rail-handle[aria-expanded=false]")
		}
		await click(".side-rail-items .side-action, .dock .fab", label)
	}
	async function capture(name, ready, code, timeout, ...args) {
		const result = await page.waitFor(ready, code, timeout, ...args)
		requireCondition(await page.evaluate(safeToCapture), "unexpected-private-input")
		const png = await page.screenshot()
		requireCondition(await page.evaluate(safeToCapture), "unexpected-private-input")
		requireCondition(await page.evaluate(ready, ...args), code)
		save(name, png)
		return result
	}
	async function center(key, label) {
		await click(".settings-tools .shortcuts button", label)
		await capture(key, centerReady, key + "-panel-incomplete", 25000, key, label)
		await click(".settings-tools .center .back", "‹ 收起")
		await page.waitFor(() => !document.querySelector(".settings-tools .center"), "settings-panel-not-closed")
	}
	return {
		async intro() {
			await page.waitFor(appReady, "webview-bridge-unavailable", 25000)
			const view = await page.waitFor(startup, "intro-not-ready", 15000, reuse)
			if (view === "intro") await click(".intro-mask .intro-skip", "稍后再说")
			if (view === "settings") await click(".settings-sheet-head .x")
			if (view === "radio") await click(".radio-page .close-btn")
			await page.waitFor(() => !document.querySelector(".intro-mask, .sheet-mask, .radio-page") &&
				!!document.querySelector(".side-rail-handle, .dock .fab"), "home-not-ready")
			return {firstRun: view === "intro", nativeBridges: true}
		},
		async radio() {
			const previous = await page.evaluate(feedAttempts)
			requireCondition(Number.isSafeInteger(previous), "usage-ledger-incomplete")
			await menu("电台")
			await click(".radio-nav .browse", "逛逛")
			await find(".newsroom .sources > summary")
			if (await page.evaluate(() => !document.querySelector(".newsroom .sources")?.open)) {
				await click(".newsroom .sources > summary")
			}
			if (reuse) await click(".newsroom .channels .sync")
			const state = await capture("radio", radioState, "missing-source-state", 10000)
			if (!state.unavailable) state.newFeedAttempts = await page.waitFor(feedAttempts, "missing-fresh-feeds", 3000, previous)
			await click(".radio-page .close-btn[aria-label=关闭电台]")
			await page.waitFor(() => !document.querySelector(".radio-page"), "radio-not-closed")
			return state
		},
		async settings() {
			await menu("设置")
			await find(".settings-tabs [role=tab]", "基础设置")
			if (!await page.evaluate(safeToCapture)) throw new DeviceFailure("unexpected-private-input")
			for (const label of ["我的数据", "API 用量", "资源"]) await find(".settings-tools .shortcuts button", label)
		},
		data: () => center("data", "我的数据"),
		usage: () => center("usage", "API 用量"),
		resources: () => center("resources", "资源"),
	}
}

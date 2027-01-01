// Use a separate navigation with the existing App harness, renderer and CDP session.
export function setupCompanionFixture() {
	if (location.search !== "?companion") return
	const state = window.__companion = {open:false, epoch:"1", active:false, frame:null, calls:[], cancelled:[]}
	window.NoriLook = {
		opened() { const open = state.open; state.open = false; return open },
		previewVisible(value) { state.hideFromRecents = value },
		status: () => state.active ? "active" : "idle",
		version: () => state.epoch,
		supported: () => true,
		take() { const frame = state.frame; state.frame = null; return JSON.stringify(frame || {}) },
		stop() { state.active = false; state.epoch = String(Number(state.epoch)+1) },
		sample() {},
		point(...args) { state.point = args },
		hideSelection() { state.point = null },
	}
	state.share = () => {
		const canvas = document.createElement("canvas")
		canvas.width = 120
		canvas.height = 80
		const brush = canvas.getContext("2d")
		brush.fillStyle = "#ff4040"
		brush.fillRect(0,0,120,80)
		state.open = state.active = true
		state.frame = {image:canvas.toDataURL(), lease:state.epoch, frame:"8"}
		window.dispatchEvent(new Event("nori-open-look"))
	}
	Object.assign(window.NoriChat, {
		readUsage: () => JSON.stringify({rows:[{id:1, task:"task", kind:"vision", plan:"fixture", started:Date.now(), state:"cancelled"}], incomplete:false}),
		chatRequest(id) { queueMicrotask(() => window.__noriChatRes?.(JSON.stringify({requestId:id,ok:true,content:"{}"}))) },
		chatRequestForLook(id, base, key, model, body, thinking, lease) { state.calls.push({id, lease, body: JSON.parse(body)}) },
		chatRequestStop(id) { state.cancelled.push(id) },
	})
}

export async function checkCompanionCenters({js, tick, check, until, settings}) {
	await tick("window.__companion.share()")
	await until(() => js('document.querySelector("dialog.look canvas")?.width === 120'), "look preview")
	check("opening the preview asks Android to suppress the recent tasks snapshot", await js("__companion.hideFromRecents === true"))
	await tick(`(() => {
		document.querySelector(".look .tools + label input").click()
		const img = document.querySelector(".look img")
		img.setPointerCapture = () => {}
		const box = img.getBoundingClientRect()
		for (const [type,x] of [["pointerdown",.25],["pointerup",.75]]) {
			img.dispatchEvent(new PointerEvent(type,{clientX:box.left+box.width*x,clientY:box.top+box.height*x}))
		}
	})()`)
	check("confirmed crop passes only the grant, frame and normalized coordinates", await js(
		'__companion.point?.length === 6 && __companion.point[0] === "1" && __companion.point[1] === "8" && Math.abs(__companion.point[4]-.5)<.02'))
	await tick('document.querySelector(".look .mark").click()')
	check("closing preview marker clears desktop target", await js("!__companion.point"))
	check("the new picture remains local until confirmation", await js('!__companion.calls.length && !__requests.length'))
	await tick('Array.from(document.querySelectorAll(".look button")).find(b => b.textContent === "确认发送预览选区").click()')
	await until(() => js("__companion.calls.length === 1"), "confirmed vision request")
	check("vision dispatch uses the captured version and only the selected material", await js(
		'__companion.calls[0].lease === "1" && __companion.calls[0].body.length === 2 && __companion.calls[0].body[1].content[1].image_url.url.startsWith("data:image/jpeg")'))
	await tick("window.NoriLook.stop()")
	await until(() => js('!document.querySelector(".look canvas") && __companion.cancelled.includes(__companion.calls[0].id)'), "revoked image released")
	await tick('window.__noriChatRes?.(JSON.stringify({requestId:__companion.calls[0].id,ok:true,content:"late vision"}))')
	check("revoked vision cannot write a late result to the dialog or history", await js(
		'!document.querySelector(".look article") && !JSON.stringify(__files).includes("late vision") && !JSON.stringify(__files).includes("data:image/")'))
	check("Android back consumes the transient view before the host", await js("window.__noriLookBack()"))
	check("closing the preview releases the recent tasks override", await js("__companion.hideFromRecents === false"))
	await settings()
	await tick('document.querySelector(".settings-tools .shortcuts button").click()')
	await until(() => js('document.querySelector(".data-center fieldset")?.disabled === false'), "data inventory")
	check("an inaccessible native ledger is distinguished from an empty ledger", await js(
		'Array.from(document.querySelectorAll(".data-center .data-row")).some(r => r.textContent.includes("专注记录") && !r.textContent.includes("0 项") && r.querySelector("input").disabled)'))
	await tick('(() => {const search = document.querySelector(".settings-tools input[type=search]");search.value="用量";search.dispatchEvent(new Event("input",{bubbles:true}))})()')
	await tick('document.querySelector(".settings-tools .results button").click()')
	check("settings search opens the usage page with unknown costs distinguished", await js(
		'document.querySelector(".usage").textContent.includes("未计价 1 次") && !document.querySelector(".data-center")'))
	await tick('document.querySelector(".settings-tools .shortcuts button:last-child").click()')
	check("resource center handles an unavailable native catalog", await js('!!document.querySelector(".resources [role=status]")'))

	check("lock hint remains visible and the retired journal is gone", await js(
		'document.querySelector(".tag-hint").textContent.includes("长按锁定") && !/角色手[帐账]/.test(document.querySelector(".settings-shell").textContent)'))
	check("player fits between the settings title and back button", await js(`(() => {
		const head = document.querySelector(".sheet-head")
		const player = head.querySelector(".sheet-title + .settings-bgm-player")
		return !!player?.offsetWidth && head.scrollWidth <= head.clientWidth && player.nextElementSibling.matches(".x")
	})()`))
	const downloads = await js('(' + exerciseDownloads.toString() + ')()')
	for (const [label, passed] of Object.entries(downloads)) check(label, passed)
	const result = await js('(' + exerciseRecovery.toString() + ')()')
	for (const [label, passed] of Object.entries(result)) check(label, passed)
}

async function exerciseRecovery() {
	const {checkpoint} = await import("/src/services/transfer/journal.ts")
	const {preview, restore} = await import("/src/services/transfer/restore.ts")
	const key = "radio.interests.v1"
	const previous = localStorage.getItem(key)
	const marker = "nori.character.v1.fixture"
	const previousMarker = localStorage.getItem(marker)
	const results = {}
	try {
		localStorage.removeItem(key)
		localStorage.removeItem(marker)
		const rows = [
			{name:key, raw:JSON.stringify(["海洋"])},
			{name:marker, raw:JSON.stringify({page:1,updated:1,shown:0,sketch:"",plan:"",interest:""})},
		]
		const steps = await preview(rows)
		if (steps.some(step => !step.after)) throw Error("unexpected preflight rejection")
		const job = {created:Date.now(), steps, cursor:0, pending:false, phase:"apply"}
		try { await restore(job, false, () => !!localStorage.getItem(key)) } catch { /* pause after step one */ }
		const interrupted = await checkpoint()
		results["interrupted transaction keeps its committed prefix"] = interrupted?.cursor === 1 && !localStorage.getItem(marker)
		await restore(interrupted, false, () => false)
		const complete = await checkpoint()
		results["continue applies the remaining store changes"] = complete?.phase === "done" && !!localStorage.getItem(marker)
		localStorage.setItem(marker, JSON.stringify({newer:true}))
		try { await restore(complete, true, () => false) } catch { /* preserve newer version */ }
		results["rollback refuses to overwrite a newer local edit"] = JSON.parse(localStorage.getItem(marker)).newer
		localStorage.setItem(marker, steps[1].after)
		await restore(await checkpoint(), true, () => false)
		results["rollback clears the journal and restores missing items"] = !localStorage.getItem(marker) && !localStorage.getItem(key) && !await checkpoint()
		return results
	} finally {
		await checkpoint(null)
		for (const [name, raw] of [[key,previous],[marker,previousMarker]]) {
			if (raw === null) localStorage.removeItem(name)
			else localStorage.setItem(name, raw)
		}
	}
}

// Exercise the same UI as the Android build, without fetching or uploading any media.
async function exerciseDownloads() {
	const outcomes = {}
	const calls = []
	const models = [{id:"ARGNori", entryBase:"ARGNori"}]
	let bgm = false, sfx = false, voice = false
	const resources = {client:10, origins:[], installed:[], items:[]}
	window.NoriResources = {
		request(token, action) {
			if (action === "cacheVoice") { voice = true; calls.push("cache") }
			queueMicrotask(() => window.__noriResourceResult(JSON.stringify({ok:true, token, snapshot:{...resources, voice}})))
			return true
		},
	}
	window.NoriBridge = {
		listInstalled: () => JSON.stringify(models),
		download(id) {
			calls.push(id)
			models.push({id,entryBase:id})
			queueMicrotask(() => window.__noriModelRes(JSON.stringify({ok:true,entryBase:id})))
		},
	}
	Object.assign(window.NoriChat, {
		bgmStatus: () => JSON.stringify({ready:bgm}),
		bgmDownload() {
			calls.push("bgm")
			setTimeout(() => { bgm = true; window.__noriBgmRes('{"stage":"done"}') }, 15)
			return "ok"
		},
		sfxStatus: () => JSON.stringify({ready:sfx}),
		downloadSfx() {
			calls.push("sfx")
			setTimeout(() => {
				sfx = calls.filter(call => call === "sfx").length > 1
				window.__noriSfxDownloadRes(JSON.stringify({ok:sfx,total:5,done:sfx ? 5 : 0,failed:sfx ? [] : ["file"]}))
			}, 15)
			return "ok"
		},
		createPresetCloneVoice() { calls.push("upload") },
		createQwen4Voice() { calls.push("upload") },
	})
	const original = window.fetch
	window.fetch = (url, options) => {
		if (url !== "https://c8b197e2.pinme.dev") return original(url, options)
		calls.push("persona")
		return Promise.resolve(new Response("Nori fixture"))
	}
	const click = async () => {
		document.querySelector(".download-all button").click()
		const deadline = Date.now() + 2500
		do {
			await new Promise(resolve => setTimeout(resolve, 30))
			if (Date.now() > deadline) throw Error("batch download timeout")
		} while (document.querySelector(".download-all button").textContent.trim() !== "一键下载")
		return document.querySelector(".download-all [role=status]").textContent
	}
	try {
		const originalCanvas = document.querySelector(".l2d-host canvas")
		const first = await click()
		outcomes["adding a second model keeps the mounted stage"] = !!originalCanvas &&
			document.querySelector(".l2d-host canvas") === originalCanvas
		outcomes["download skips installed model, queues missing assets and never clones"] =
			calls.join() === "Nori,bgm,sfx,cache,persona" && window.__files["persona.md"] === "Nori fixture"
		outcomes["partial failure identifies the missing pack"] = first.includes("未完成：音效")
		window.__files["persona.md"] = "my own persona"
		const second = await click()
		outcomes["retry only fetches failed audio and keeps user persona"] = second.includes("补齐 1 项") &&
			calls.join() === "Nori,bgm,sfx,cache,persona,sfx" && window.__files["persona.md"] === "my own persona"
		outcomes["repeated tap after completion downloads nothing"] = (await click()).includes("齐全") && calls.length === 6
	} finally { window.fetch = original }
	return outcomes
}

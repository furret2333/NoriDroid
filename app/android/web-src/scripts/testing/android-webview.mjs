import {setTimeout as delay} from "node:timers/promises"
import {DeviceFailure, requireCondition} from "./android-device.mjs"
import {createCdpReplies} from "./cdp-replies.mjs"

const entry = "https://appassets.androidplatform.net/assets/web/index.html"

// Only a single, unattached main page of our debuggable process is usable. Never
// follow addresses returned by the target outside the owned loopback forward.
export function mainPage(pages, port) {
	requireCondition(Array.isArray(pages), "webview-target-list")
	const matches = pages.filter(item => item?.type === "page" && item.url === entry)
	if (!matches.length) return
	requireCondition(matches.length === 1, "ambiguous-webview")
	const item = matches[0]
	let url
	try { url = new URL(item.webSocketDebuggerUrl) } catch { throw new DeviceFailure("webview-not-available") }
	requireCondition(typeof item.id === "string" && url.protocol === "ws:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
		url.port === String(port) && !url.search && !url.hash && !url.username && !url.password &&
		/^[A-Za-z0-9_-]+$/.test(item.id) && url.pathname === "/devtools/page/" + item.id, "unexpected-webview-address")
	return "ws://127.0.0.1:" + port + url.pathname
}

async function discover({port, check}, signal) {
	const deadline = Date.now() + 15000
	let verifyAt = Date.now() + 1000
	let reason = "webview-transport-timeout"
	while (Date.now() < deadline) {
		signal.throwIfAborted()
		if (Date.now() >= verifyAt) {
			await check()
			verifyAt = Date.now() + 1000
		}
		try {
			const response = await fetch("http://127.0.0.1:" + port + "/json/list", {
				signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]), redirect: "error",
			})
			if (response.ok) {
				reason = "webview-invalid-list"
				const address = mainPage(await response.json(), port)
				if (address) return address
				reason = "main-webview-not-ready"
			} else {
				reason = "webview-http-failed"
				await response.body?.cancel()
			}
		} catch (error) {
			if (error instanceof DeviceFailure) throw error
			// ADB can accept the forward before the embedded WebView has started.
		}
		await delay(125, undefined, {signal})
	}
	throw new DeviceFailure(reason)
}

async function connect(address, signal) {
	signal.throwIfAborted()
	const socket = new WebSocket(address)
	const replies = createCdpReplies(8000)
	let next = 0, closed = false, exceptions = 0
	function close() {
		if (closed) return
		closed = true
		signal.removeEventListener("abort", close)
		replies.clear(new DeviceFailure("webview-disconnected"))
		socket.close()
	}
	socket.addEventListener("close", close)
	socket.addEventListener("error", close)
	signal.addEventListener("abort", close, {once: true})
	try {
		await new Promise((resolve, reject) => {
			const failed = () => reject(new DeviceFailure("webview-connect-failed"))
			const timer = setTimeout(failed, 5000)
			socket.addEventListener("open", () => { clearTimeout(timer); resolve() }, {once: true})
			socket.addEventListener("close", () => { clearTimeout(timer); failed() }, {once: true})
		})
	} catch (error) { close(); throw error }
	socket.addEventListener("message", event => {
		try {
			const response = JSON.parse(event.data)
			if (response.method === "Runtime.exceptionThrown") exceptions++
			if (response.id) replies.receive(response)
		} catch { close() }
	})
	async function send(method, params = {}) {
		requireCondition(!closed && socket.readyState === WebSocket.OPEN, "webview-disconnected")
		const id = ++next
		try {
			socket.send(JSON.stringify({id, method, params}))
			return await replies.wait(id, method)
		} catch { throw new DeviceFailure("webview-command-failed") }
	}
	return {send, close, exceptions: () => exceptions}
}

export async function connectWebview(device, signal) {
	const transport = await device.debugTransport()
	let session
	async function close() {
		session?.close()
		await transport.close()
	}
	try {
		const address = await discover(transport, signal)
		await transport.check()
		session = await connect(address, signal)
		await session.send("Runtime.enable")
	} catch (error) {
		await close()
		throw error
	}

	async function evaluate(fn, ...args) {
		signal.throwIfAborted()
		const expression = "location.href === " + JSON.stringify(entry) + " ? (" +
			fn.toString() + ")(..." + JSON.stringify(args) + ") : undefined"
		const response = await session.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true})
		requireCondition(!response.exceptionDetails && response.result, "webview-evaluation-failed")
		return response.result.value
	}
	async function waitFor(fn, code, timeoutMs = 15000, ...args) {
		const deadline = Date.now() + timeoutMs
		do {
			const value = await evaluate(fn, ...args)
			if (value) return value
			await delay(75, undefined, {signal})
		} while (Date.now() < deadline)
		throw new DeviceFailure(code)
	}
	async function screenshot() {
		// Wait for a paint before capturing the native surface, including overlays.
		await evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
		await transport.check()
		return device.capture()
	}
	return {evaluate, waitFor, screenshot, check: transport.check, close, exceptions: session.exceptions}
}

import {execFile} from "node:child_process"
import {existsSync, readFileSync, writeFileSync} from "node:fs"
import {createHash} from "node:crypto"
import {setTimeout as delay} from "node:timers/promises"
import {promisify} from "node:util"
import path from "node:path"

const run = promisify(execFile)
const release = "com.noridroid"
const smoke = release + ".smoke"
export class DeviceFailure extends Error {}
export function requireCondition(value, code) {
	if (!value) throw new DeviceFailure(code)
}

export function parseArguments(args) {
	const fields = new Map()
	for (const arg of args) {
		const match = /^--(serial|apk)=(.+)$/.exec(arg)
		const name = match?.[1] ?? arg
		requireCondition((match || ["--isolated", "--webview", "--reuse"].includes(name)) && !fields.has(name), "arguments")
		fields.set(name, match?.[2] ?? true)
	}
	const serial = fields.get("serial"), apk = fields.get("apk")
	requireCondition(fields.has("--isolated") && !!serial && !!apk, "arguments")
	requireCondition(path.isAbsolute(apk) && /\.apk$/i.test(apk), "absolute-apk-required")
	const candidate = /^(?:emulator-|127\.0\.0\.1:|localhost:|cvd-)([1-9]\d{0,4})$/.exec(serial)
	requireCondition(candidate && Number(candidate[1]) <= 65535, "local-virtual-serial-required")
	const webview = fields.has("--webview"), reuse = fields.has("--reuse")
	requireCondition(!reuse || webview, "arguments")
	return {serial, apk, webview, reuse}
}

// No command output is emitted. It may contain the local SDK path, UI text or other devices.
export async function execute(file, args, signal, code, timeout = 20000, encoding = "utf8") {
	try {
		const {stdout} = await run(file, args, {encoding, signal, timeout, maxBuffer: 24 << 20, windowsHide: true})
		return stdout
	} catch (error) {
		throw new DeviceFailure(signal.aborted ? "interrupted" : error.killed ? "timeout" : code)
	}
}

// Avo can open the app on its own display. Input uses a logical ID, while screencap
// expects the matching SurfaceFlinger physical ID (too large for a JS Number).
export function appDisplay(windows, webview = false) {
	const top = windows.match(/\bmTopFocusedDisplayId=(\d+)\b/)?.[1]
	const displays = windows.split(/(?=^\s*Display: mDisplayId=\d+\b)/m).filter(part => /^\s*Display: mDisplayId=\d+\b/.test(part))
	const candidates = displays.length ? displays.filter(part => top === undefined ||
		part.match(/mDisplayId=(\d+)\b/)?.[1] === top) : [windows]
	requireCondition(candidates.length === 1, "ambiguous-display")
	const matches = [...candidates[0].matchAll(/\bmCurrentFocus=([^\r\n]+)/g)]
	requireCondition(matches.length === 1, "ambiguous-display")
	const focus = matches[0][1]
	if (/permissioncontroller|packageinstaller|GrantPermissionsActivity/i.test(focus)) {
		throw new DeviceFailure("permission-dialog")
	}
	const expected = webview ? /\bcom\.noridroid\.smoke\/com\.noridroid\.MainActivity\b/ :
		/\bcom\.noridroid\/(?:com\.noridroid)?\.MainActivity\b/
	requireCondition(expected.test(focus), "outside-app-or-locked")
	return top ?? candidates[0].match(/mDisplayId=(\d+)\b/)?.[1] ?? "0"
}
export function captureDisplay(info, logical) {
	const matches = [...info.matchAll(/\bmDisplayId=(\d+)\s+mPrimaryDisplayDevice=[^\r\n]*\(local:(\d+)\)/g)]
		.filter(match => match[1] === logical)
	requireCondition(matches.length === 1, "unknown-capture-display")
	return matches[0][2]
}

// Avo removes the per-app display asynchronously after force-stop. Starting
// against that same display while it is being detached can leave a black window.
export async function stopAvoSmoke(shell, signal) {
	const windows = await shell("dumpsys", "window")
	const focused = /\bmCurrentFocus=[^\r\n]*\bcom\.noridroid\.smoke\/com\.noridroid\.MainActivity\b/
	const previous = windows.split(/(?=^\s*Display: mDisplayId=\d+\b)/m)
		.filter(part => focused.test(part))
		.map(part => part.match(/Display: mDisplayId=(\d+)\b/)?.[1]).filter(id => id && id !== "0")
	await shell("am", "force-stop", smoke)
	const deadline = Date.now() + 10000
	while (Date.now() < deadline) {
		const current = await shell("dumpsys", "window")
		const displays = new Set([...current.matchAll(/Display: mDisplayId=(\d+)\b/g)].map(match => match[1]))
		if (displays.size && previous.every(id => !displays.has(id)) && !focused.test(current)) return
		await delay(150, undefined, {signal})
	}
	throw new DeviceFailure("previous-display-still-attached")
}

// Bind reuse to the installation created by this runner, not just to a build
// that happens to be signed with the local debug certificate.
export function smokeReceipt(directory, serial, installedPath, digest, reuse) {
	const key = createHash("sha256").update(JSON.stringify([serial, installedPath, digest])).digest("hex")
	const receipt = path.join(directory, ".smoke-" + key)
	if (reuse) requireCondition(existsSync(receipt), "unknown-smoke-install")
	else writeFileSync(receipt, "", {flag: "wx", mode: 0o600})
}

export async function localDevice(serial, signal, webview = false) {
	const app = webview ? smoke : release
	const activity = app + "/com.noridroid.MainActivity"
	for (const key of ["ADB_SERVER_SOCKET", "ADB_SERVER_PORT", "ADB_SERVER_HOST",
		"ANDROID_ADB_SERVER_ADDRESS", "ANDROID_ADB_SERVER_PORT", "ANDROID_ADB_SERVER_HOST"]) {
		requireCondition(!process.env[key], "custom-adb-server")
	}
	const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
	const sdkAdb = sdk && path.join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")
	const adb = sdkAdb && existsSync(sdkAdb) ? sdkAdb : "adb"
	const host = ["-H", "127.0.0.1", "-P", "5037"]
	const list = await execute(adb, [...host, "devices", "-l"], signal, "adb-not-ready")
	const targets = list.split(/\r?\n/).filter(line => {
		const [name, state] = line.trim().split(/\s+/)
		return name === serial && state === "device"
	})
	const transport = /\btransport_id:(\d+)\b/.exec(targets[0] || "")?.[1]
	requireCondition(targets.length === 1 && transport, "device-missing-ambiguous-or-unauthorized")
	// Never silently re-select a different device when a serial gets reused.
	const call = (args, code, timeout, encoding) =>
		execute(adb, [...host, "-t", transport, ...args], signal, code, timeout, encoding)
	const shell = (...args) => call(["shell", ...args], "android-shell").then(output => output.trim())
	const property = name => shell("getprop", name)
	const hardware = await property("ro.hardware")
	const avd = [await property("ro.kernel.qemu"), await property("ro.boot.qemu")].includes("1") &&
		/^(ranchu|goldfish)$/.test(hardware)
	const product = await property("ro.product.name")
	const avo = product === "avo_droid" && await property("ro.product.manufacturer") === "Avo" &&
		await property("ro.product.device") === "avo_droid"
	const cvd = /^cutf_cvm(?:_.*)?$/.test(hardware) && (avo || /^(?:aosp_)?(?:cf_|vsoc_)/.test(product))
	requireCondition(avd || cvd, "virtual-hardware-required")
	const api = Number(await property("ro.build.version.sdk"))
	requireCondition(Number.isSafeInteger(api) && api >= 24 && await property("sys.boot_completed") === "1", "device-not-ready")
	const users = await shell("pm", "list", "users")
	requireCondition((users.match(/UserInfo\{/g) || []).length === 1 && users.includes("UserInfo{0:") &&
		await shell("am", "get-current-user") === "0", "dedicated-single-user-required")
	async function installed() {
		const packages = (await shell("pm", "list", "packages", "-u", "--user", "0")).split(/\r?\n/)
		requireCondition(packages.includes("package:android") && packages.every(line => /^package:\S+$/.test(line)), "cannot-read-install-state")
		requireCondition(!packages.includes("package:" + release), "existing-package-or-data")
		return packages.includes("package:" + smoke)
	}
	async function verifySmoke(apk, directory, reuse) {
		requireCondition(webview && await installed(), "smoke-install-required")
		// Only reuse the exact verified debug artifact on an explicitly isolated emulator.
		const match = /^package:(\/data\/app\/[A-Za-z0-9._~+\/=-]+\/base\.apk)$/.exec(await shell("pm", "path", smoke))
		requireCondition(match, "unexpected-smoke-install")
		const sum = createHash("sha256").update(readFileSync(apk)).digest("hex")
		const digest = await shell("sha256sum", match[1])
		requireCondition(digest.split(/\s+/)[0] === sum, "smoke-apk-changed")
		smokeReceipt(directory, serial, match[1], sum, reuse)
	}
	async function cleanInstall(apk) {
		requireCondition(!await installed(), "existing-package-or-data")
		// Check only existence. Never enumerate or read files from Downloads.
		const state = await shell("if [ -d /sdcard/Download ] && [ -r /sdcard/Download ] && [ -x /sdcard/Download ] && [ ! -e /sdcard/Download/NoriDroid ] && [ ! -L /sdcard/Download/NoriDroid ]; then echo clean; else echo blocked; fi")
		requireCondition(state === "clean", "existing-or-inaccessible-downloads")
		const result = await call(["install", "-R", apk], "install-not-supported-or-failed", 180000)
		requireCondition(/^Success\s*$/m.test(result), "install-not-confirmed")
	}
	async function start(reuse) {
		// Reuse keeps data, not a potentially stalled WebView debugging socket.
		requireCondition(!reuse || webview, "smoke-build-required")
		if (reuse && avo) await stopAvoSmoke(shell, signal)
		display = undefined
		const result = await shell("am", "start", ...(reuse && !avo ? ["-S"] : []), "-W", "-n", activity)
		requireCondition(/^Status: ok\s*$/m.test(result) && !/Error:|Exception/.test(result), "launch-failed")
	}
	let display
	async function awaitWindow() {
		// Avo first launches on display 0, then moves the Activity to its own window.
		// Observe the hand-off without interacting with other apps or granting permissions.
		const since = Date.now()
		let last, stableAt
		while (Date.now() - since < 12000) {
			try {
				const current = await foreground(false)
				if (last !== current) { last = current; stableAt = Date.now() }
				if (Date.now() - stableAt >= 300 && (!avo || current !== "0" || Date.now() - since > 4000)) {
					display = current
					return
				}
			} catch (error) {
				if (!["outside-app-or-locked", "ambiguous-display"].includes(error.message)) throw error
				last = undefined
			}
			await delay(120, undefined, {signal})
		}
		throw new DeviceFailure("outside-app-or-locked")
	}
	async function foreground(lock = true) {
		const current = appDisplay(await shell("dumpsys", "window"), webview)
		if (lock) display ??= current
		requireCondition(display === undefined || current === display, "display-changed")
		return current
	}
	async function dump() {
		await foreground()
		const xml = await call(["shell", "-tt", "uiautomator", "dump", "/dev/tty"], "ui-dump-failed")
		requireCondition(xml.includes("<hierarchy ") && xml.includes("</hierarchy>"), "ui-tree-unavailable")
		await foreground()
		return xml
	}
	async function tap(x, y) {
		requireCondition([x, y].every(n => Number.isSafeInteger(n) && n > 0), "invalid-bounds")
		const logical = await foreground()
		const args = logical === "0" ? [] : ["-d", logical]
		await shell("input", ...args, "tap", String(x), String(y))
	}
	async function capture() {
		const logical = await foreground()
		const args = logical === "0" ? [] : ["-d", captureDisplay(await shell("dumpsys", "display"), logical)]
		const png = await call(["exec-out", "screencap", ...args, "-p"], "screenshot-failed", 20000, "buffer")
		requireCondition(png.length > 128 && png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", "screenshot-invalid")
		await foreground()
		return png
	}
	async function processId() {
		const pid = await shell("pidof", app)
		requireCondition(/^[1-9]\d*$/.test(pid), "app-process-missing")
		return pid
	}
	async function debugTransport() {
		requireCondition(webview, "smoke-build-required")
		await foreground()
		const pid = await processId()
		const socket = "localabstract:webview_devtools_remote_" + pid
		// An abort between allocating the port and reading its number must not leak the forward.
		const forward = (...args) => execute(adb, [...host, "-t", transport, "forward", ...args],
			new AbortController().signal, "adb-forward-failed", 8000)
		const port = (await forward("--no-rebind", "tcp:0", socket)).trim()
		requireCondition(/^\d{1,5}$/.test(port) && +port > 0 && +port <= 65535, "invalid-forward")
		async function close() {
			const entries = (await forward("--list")).split(/\r?\n/).map(line => line.trim().split(/\s+/))
			const found = entries.filter(row => row[1] === "tcp:" + port)
			if (!found.length) return
			requireCondition(found.length === 1 && found[0][0] === serial && found[0][2] === socket, "forward-ownership-changed")
			await forward("--remove", "tcp:" + port)
		}
		async function check() {
			await foreground()
			requireCondition(pid === await processId(), "app-process-changed")
		}
		return {port, check, close}
	}
	async function diagnostics() {
		const pid = await processId()
		const log = await call(["logcat", "-d", "--pid=" + pid, "-t", "500", "-v", "brief"], "app-log-unavailable")
		return {
			crashes: (log.match(/FATAL EXCEPTION|Fatal signal \d+/g) || []).length,
			webErrors: (log.match(/Uncaught (?:TypeError|Error|ReferenceError|SyntaxError)/g) || []).length,
			rendererExits: (log.match(/onRenderProcessGone|Renderer process .*crash/gi) || []).length,
		}
	}
	return {type: avd ? "AVD" : "Cuttlefish", api, cleanInstall, verifySmoke, start, awaitWindow, dump, tap, capture, diagnostics, debugTransport}
}

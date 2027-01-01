// Device-only smoke test. Never discover a default target, reinstall, grant permissions or erase data.
import {constants, copyFileSync, mkdirSync, mkdtempSync, openSync, closeSync, unlinkSync, writeFileSync} from "node:fs"
import path from "node:path"
import {DeviceFailure, execute, localDevice, parseArguments, requireCondition} from "./testing/android-device.mjs"
import {androidJourney} from "./testing/android-ui.mjs"
import {connectWebview} from "./testing/android-webview.mjs"
import {webviewJourney} from "./testing/android-webview-journey.mjs"

const root = path.resolve(import.meta.dirname, "..")
const reports = path.resolve(root, "../app/build/reports/avo")
const usage = [
	"pnpm test:android --isolated --serial=emulator-5554 --apk=/absolute/path/to/release.apk",
	"pnpm test:android:fast --isolated --serial=emulator-5554 --apk=/absolute/path/to/smoke.apk [--reuse]",
	"Requires a fresh local AVD or Cuttlefish, no account, unlocked, already visible to local adb.",
	"Only --webview accepts --reuse. Restarts the identical runner-installed smoke APK, retaining test data.",
	"Verifies the APK before device access. Leaves the new installation in place.",
	"Reports under app/android/app/build/reports/avo. Release uses real public feeds. Smoke uses synthetic feed responses.",
].join("\n")

async function main(args) {
	if (args.length === 1 && ["--help", "-h"].includes(args[0])) { console.log(usage); return }
	const {serial, apk, webview, reuse} = parseArguments(args)
	const lock = path.join(reports, "runner.lock")
	mkdirSync(reports, {recursive: true})
	let fd
	try { fd = openSync(lock, "wx", 0o600) } catch { throw new DeviceFailure("runner-lock-unavailable") }
	const controller = new AbortController()
	const signal = controller.signal
	const interrupt = () => controller.abort()
	process.on("SIGINT", interrupt)
	process.on("SIGTERM", interrupt)
	const report = {mode: webview ? "webview" : "system", feed: webview ? "fixture" : "live", reuse, started: new Date().toISOString(), complete: false, ok: false, steps: [], images: []}
	const code = error => signal.aborted ? "interrupted" : error instanceof DeviceFailure ? error.message : "runner-or-filesystem-error"
	let dir, copy, device, page, launched = false
	function flush() {
		writeFileSync(path.join(dir, "results.json"), JSON.stringify(report, null, 2) + "\n", {mode: 0o600})
	}
	async function step(name, perform) {
		const start = Date.now()
		const record = {name, ok: false}
		report.steps.push(record)
		flush()
		try {
			requireCondition(!signal.aborted, "interrupted")
			const result = await perform()
			if (result) record.result = result
			record.ok = true
		} catch (error) {
			record.error = code(error)
			throw error
		} finally {
			record.ms = Date.now() - start
			flush()
			console.log((record.ok ? "PASS " : "FAIL ") + name)
		}
	}
	try {
		writeFileSync(fd, JSON.stringify({pid: process.pid, started: report.started}) + "\n")
		dir = mkdtempSync(path.join(reports, report.started.replace(/[:.]/g, "-") + "-"))
		await step("verify-apk", async () => {
			const snapshot = path.join(dir, "candidate.apk")
			copyFileSync(apk, snapshot, constants.COPYFILE_EXCL)
			copy = snapshot
			if (webview) {
				await execute(process.execPath, [path.join(root, "scripts/smoke-apk.mjs"), "verify", copy], signal,
					"verify-smoke-failed", 180000)
				return
			}
			const pnpm = process.env.npm_execpath
			requireCondition(pnpm && /^pnpm\.(?:c|m)?js$/i.test(path.basename(pnpm)), "run-with-pnpm")
			await execute(process.execPath, [pnpm, "--dir", root, "verify:apk", "-ApkPath", copy], signal, "verify-apk-failed", 180000)
			await execute(process.execPath, [path.join(root, "scripts/smoke-apk.mjs"), "check-release", copy], signal,
				"release-debug-check-failed", 30000)
		})
		await step("isolated-target", async () => {
			device = await localDevice(serial, signal, webview)
			return {type: device.type, api: device.api}
		})
		await step(reuse ? "reuse-verified-smoke" : "fresh-install", async () => {
			if (!reuse) await device.cleanInstall(copy)
			if (webview) await device.verifySmoke(copy, reports, reuse)
		})
		await step("launch", async () => {
			await device.start(reuse)
			await device.awaitWindow()
			launched = true
			if (webview) page = await connectWebview(device, signal)
		})
		const save = (name, image) => {
			const file = name + ".png"
			writeFileSync(path.join(dir, file), image, {mode: 0o600, flag: "wx"})
			report.images.push(file)
		}
		const ui = page ? webviewJourney(page, save, reuse) : androidJourney(device, signal, save)
		const started = Date.now()
		for (const name of ["intro", "radio", "settings", "data", "usage", "resources"]) {
			await step(name, async () => {
				await page?.check()
				return ui[name]()
			})
		}
		report.journeyMs = Date.now() - started
		report.complete = true
	} catch (error) {
		report.error = code(error)
	} finally {
		if (page) {
			report.webExceptions = page.exceptions()
			if (report.webExceptions) report.error ??= "runtime-errors"
			try { await page.close() } catch { report.error ??= "forward-cleanup-failed" }
		}
		if (launched && !signal.aborted) {
			try {
				report.logCounts = await device.diagnostics()
				if (Object.values(report.logCounts).some(Boolean)) report.error ??= "runtime-errors"
			} catch (error) { report.error ??= code(error) }
		}
		for (const cleanup of [() => { if (copy) unlinkSync(copy) }, () => closeSync(fd), () => unlinkSync(lock)]) {
			try { cleanup() } catch { report.error ??= "cleanup-failed" }
		}
		process.off("SIGINT", interrupt)
		process.off("SIGTERM", interrupt)
		if (signal.aborted) report.error = "interrupted"
		const unavailable = report.steps.find(step => step.name === "radio")?.result?.unavailable
		if (unavailable) report.error ??= "feed-degraded"
		report.finished = new Date().toISOString()
		report.ok = report.complete && !report.error && report.steps.length === 10 && report.steps.every(step => step.ok)
		if (dir) {
			flush()
			console.log("Report " + path.relative(root, path.join(dir, "results.json")))
		}
		if (!report.ok) throw new DeviceFailure(report.error || "incomplete")
		console.log("PASS Android " + report.mode + ", 10/10 steps, UI journey " + report.journeyMs + " ms. Device permissions and real hardware remain unverified.")
	}
}
try {
	await main(process.argv.slice(2))
} catch (error) {
	const reason = error instanceof DeviceFailure ? error.message : "runner-or-filesystem-error"
	console.error("FAIL Android smoke (" + reason + ")")
	if (reason === "arguments") console.error(usage)
	process.exitCode = reason === "interrupted" ? 130 : 1
}

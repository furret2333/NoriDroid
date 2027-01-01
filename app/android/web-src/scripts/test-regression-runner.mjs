// Exercise the real CLI against disposable Node-only fixtures. No browser, real
// project artifacts, application source, or project test lock is touched.
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import {
	copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
	rmSync, statSync, writeFileSync,
} from "node:fs"
import {tmpdir} from "node:os"
import path from "node:path"
import {appDisplay, captureDisplay, parseArguments, smokeReceipt, stopAvoSmoke} from "./testing/android-device.mjs"
import {androidJourney} from "./testing/android-ui.mjs"
import {mainPage} from "./testing/android-webview.mjs"
import {createCdpReplies} from "./testing/cdp-replies.mjs"

const runner = path.join(import.meta.dirname, "run-regression.mjs")
const parent = path.resolve(tmpdir())
const fixtures = []
const artifactNames = ["chat-bundle-for-tests.mjs", "chat-bundle.mjs", "stage-bundle.mjs", "cosy-models-bundle.mjs", "pomodoro-ui/focus-mobile.png"]
let passed = 0

function fixture(source = 'console.log("PASS fixture")', timeout, browser = false) {
	const root = mkdtempSync(path.join(parent, "nori-regression-selftest-"))
	assert.equal(path.dirname(root), parent)
	fixtures.push(root)
	mkdirSync(path.join(root, "scripts/testing"), {recursive: true})
	writeFileSync(path.join(root, "package.json"), '{"type":"module"}\n')
	copyFileSync(runner, path.join(root, "scripts/run-regression.mjs"))
	copyFileSync(path.join(import.meta.dirname, "testing/edge-path.mjs"), path.join(root, "scripts/testing/edge-path.mjs"))
	writeFileSync(path.join(root, "scripts/fixture.mjs"), source)
	const job = {name: "fixture", file: "scripts/fixture.mjs", groups: ["fixture"], ...(timeout ? {timeout} : {})}
	const browserJobs = browser ? [{...job, browser: true, ports: []}] : []
	writeFileSync(path.join(root, "scripts/testing/suites.mjs"), `export const fastSuites=${JSON.stringify([job])};export const uiSuites=${JSON.stringify(browserJobs)};export const groups=["fixture","unused"];\n`)
	return root
}

function run(root, args = ["--fast"], env = process.env) {
	const mem = path.join(root, "tmp-memcheck")
	const before = new Set(existsSync(mem) ? readdirSync(mem) : [])
	const child = spawnSync(process.execPath, [path.join(root, "scripts/run-regression.mjs"), ...args], {
		cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 15000,
	})
	if (child.error) throw child.error
	const files = existsSync(mem) ? readdirSync(mem).filter(name => name.endsWith("-results.txt") && !before.has(name)) : []
	assert.ok(files.length <= 1, "one report per CLI invocation")
	const report = files.length ? JSON.parse(readFileSync(path.join(mem, files[0]), "utf8")) : undefined
	return {...child, report, output: `${child.stdout}\n${child.stderr}`}
}

function check(name, test) {
	test()
	passed++
	console.log(`PASS ${name}`)
}

function seedArtifacts(root) {
	const originals = new Map()
	for (const [index, name] of artifactNames.entries()) {
		const file = path.join(root, "tmp-memcheck", name)
		mkdirSync(path.dirname(file), {recursive: true})
		// Deliberately include invalid UTF-8 and pre-existing local edits.
		const bytes = Buffer.from([0xff, index, 0, ...Buffer.from(`local user edit ${name}`)])
		writeFileSync(file, bytes)
		originals.set(file, bytes)
	}
	return originals
}

const unlocked = root => assert.equal(existsSync(path.join(root, "tmp-memcheck/_regression-runner.lock")), false)
const failed = result => {
	assert.notEqual(result.status, 0)
	assert.equal(result.report?.ok, false)
	assert.equal(result.report?.complete, false)
}

try {
	check("release and WebView smoke targets cannot be interchanged", () => {
		const args = ["--isolated", "--serial=127.0.0.1:5555", "--apk=" + path.resolve("fixture.apk")]
		assert.equal(parseArguments(args).webview, false)
		assert.equal(parseArguments([...args, "--webview", "--reuse"]).reuse, true)
		assert.throws(() => parseArguments([...args, "--reuse"]), /arguments/)
		assert.throws(() => parseArguments(["--webview", ...args.slice(1)]), /arguments/)
		assert.throws(() => parseArguments([args[0], "--serial=unselected", args[2], "--webview"]), /local-virtual/)
		const smoke = "mCurrentFocus=Window{f u0 com.noridroid.smoke/com.noridroid.MainActivity}"
		assert.equal(appDisplay(smoke, true), "0")
		assert.throws(() => appDisplay(smoke), /outside-app/)
		assert.throws(() => appDisplay(smoke.replace(".smoke/", "/"), true), /outside-app/)
	})
	check("smoke reuse needs proof of this exact runner installation", () => {
		const root = fixture()
		const verify = (serial = "device", apk = "installed", digest = "first") =>
			smokeReceipt(root, serial, apk, digest, true)
		assert.throws(() => verify(), /unknown-smoke-install/)
		smokeReceipt(root, "device", "installed", "first", false)
		verify()
		assert.throws(() => verify("another"), /unknown-smoke-install/)
		assert.throws(() => verify("device", "reinstalled"), /unknown-smoke-install/)
		assert.throws(() => verify("device", "installed", "changed"), /unknown-smoke-install/)
	})
	// A sequence of system UI observations, including the one immediately
	// after capture. A re-read before tapping would consume the wrong frame.
	const tree = (...labels) => labels.map((text, i) =>
		`<node package="com.noridroid" clickable="true" enabled="true" text="${text}" bounds="[${i * 20},0][${i * 20 + 20},20]"/>`
	).join("")
	const feed = "来源状态 · 5 个栏目"
	const frames = [tree("电台"), tree("关闭电台", "逛逛"), tree("关闭电台", feed), tree(feed, "关闭电台")]
	const taps = [], captures = []
	const system = androidJourney({
		dump() { assert.ok(frames.length); return frames.shift() },
		tap(x, y) { taps.push([x, y]) },
		capture() { return "image" },
	}, new AbortController().signal, (name, image) => captures.push([name, image]))
	const radio = await system.radio()
	check("system radio verifies both sides of capture and taps only the latest location", () => {
		assert.deepEqual(radio, {reportedChannels: 5})
		assert.deepEqual(taps, [[10, 10], [30, 10], [30, 10]])
		assert.deepEqual(captures, [["radio", "image"]])
		assert.equal(frames.length, 0)
	})
	frames.push(tree("稍后再说", "稍后再说", "配置文字聊天"))
	await assert.rejects(system.intro(), /ambiguous-control/)
	frames.push(tree("稍后再说", "配置文字聊天").replace("<node ", '<node password="true" '))
	await assert.rejects(system.intro(), /unexpected-private-input/)
	check("system tests refuse duplicate controls and nonempty private fields before tapping", () => {
		assert.equal(taps.length, 3)
	})
	check("WebView only connects to the main document and the allocated loopback socket", () => {
		const origin = "https://appassets.androidplatform.net/assets/web/"
		const page = {type: "page", id: "c10d", url: origin + "index.html", webSocketDebuggerUrl: "ws://localhost:50010/devtools/page/c10d"}
		const other = {...page, url: origin + "bubble.html"}
		assert.equal(mainPage([other], 50010), undefined)
		assert.equal(mainPage([other, page], 50010), "ws://127.0.0.1:50010/devtools/page/c10d")
		assert.throws(() => mainPage([page, page], 50010), /ambiguous-webview/)
		assert.throws(() => mainPage([page], 50011), /unexpected-webview-address/)
		for (const url of ["ws://example.invalid:50010/devtools/page/c10d", "ws://localhost:50010/devtools/page/else",
			"wss://localhost:50010/devtools/page/c10d", "ws://localhost:50010/devtools/page/c10d?query"]) {
			assert.throws(() => mainPage([{...page, webSocketDebuggerUrl: url}], 50010), /unexpected-webview-address/)
		}
	})
	const replies = createCdpReplies(2000)
	const pending = replies.wait(1, "one"), second = replies.wait(2, "two")
	replies.receive({id: 2, result: 42})
	replies.receive({id: 2, result: 0})
	assert.equal(await second, 42)
	replies.clear(new Error("closed"))
	await assert.rejects(pending, /closed/)
	const mainDisplay = "Display: mDisplayId=0 (organized)"
	const oldDisplay = mainDisplay + "\n  Display: mDisplayId=2 (organized)"
	const restartFrames = [oldDisplay + "\n  mCurrentFocus=Window{123 u0 com.noridroid.smoke/com.noridroid.MainActivity}", oldDisplay, mainDisplay]
	const stopped = []
	await stopAvoSmoke(async (...args) => {
		if (args[0] === "am") return stopped.push(args)
		assert.ok(restartFrames.length)
		return restartFrames.shift()
	}, new AbortController().signal)
	check("Avo reuse waits for the old display even after its window loses focus", () => {
		assert.deepEqual(stopped, [["am", "force-stop", "com.noridroid.smoke"]])
		assert.equal(restartFrames.length, 0)
	})
	check("Android runner binds input and screenshots to the focused Avo display", () => {
		const windows = [
			"  Display: mDisplayId=0 (organized)",
			"  mCurrentFocus=null",
			"  Display: mDisplayId=2 (organized)",
			"  mCurrentFocus=Window{123 u0 com.noridroid/com.noridroid.MainActivity}",
			"  mTopFocusedDisplayId=2",
		].join("\n")
		const physical = "4619827551948147201"
		const info = "mDisplayId=0\nmPrimaryDisplayDevice=Main(local:1)\n" +
			"mDisplayId=2\nmPrimaryDisplayDevice=Built-in Screen(local:" + physical + ")"
		assert.equal(appDisplay("mCurrentFocus=Window{123 u0 com.noridroid/.MainActivity}"), "0")
		assert.equal(appDisplay(windows), "2")
		assert.equal(captureDisplay(info, appDisplay(windows)), physical)
		assert.throws(() => appDisplay(windows.replace("FocusedDisplayId=2", "FocusedDisplayId=0")), /outside-app-or-locked/)
		assert.throws(() => appDisplay(windows.replace("com.noridroid/", "com.android.permissioncontroller/")), /permission-dialog/)
		assert.throws(() => appDisplay(windows.split("mTopFocused")[0]), /ambiguous-display/)
		assert.throws(() => captureDisplay(info, "3"), /unknown-capture-display/)
		assert.throws(() => captureDisplay(info + "\n" + info, "2"), /unknown-capture-display/)
	})
	check("list performs no writes and does not acquire a lock", () => {
		const root = fixture()
		const result = run(root, ["--fast", "--list"])
		assert.equal(result.status, 0)
		assert.match(result.output, /fixture/)
		assert.equal(existsSync(path.join(root, "tmp-memcheck")), false)
		assert.equal(result.report, undefined)
	})
	check("browser preflight reports a bad EDGE_BIN while listing and fast checks still work", () => {
		const root = fixture(undefined, undefined, true)
		const env = {...process.env, EDGE_BIN: path.join(root, "absent browser")}
		assert.equal(run(root, ["--ui", "--list"], env).status, 0)
		assert.equal(run(root, ["--fast"], env).status, 0)
		const result = run(root, ["--ui"], env)
		failed(result)
		assert.match(result.output, /EDGE_BIN is not an executable file/)
		unlocked(root)
	})
	for (const [name, args, message] of [
		["unknown suite", ["--fast", "--suite=missing"], /Unknown suite/],
		["empty suite", ["--fast", "--suite="], /nonempty/],
		["conflicting modes", ["--fast", "--all"], /Choose one mode/],
		["empty group selection", ["--fast", "--group=unused"], /No suites selected/],
	]) {
		check(`${name} is rejected before running jobs`, () => {
			const root = fixture('throw new Error("job must not run")')
			const result = run(root, args)
			assert.notEqual(result.status, 0)
			assert.match(result.output, message)
			assert.equal(result.report, undefined)
			assert.equal(existsSync(path.join(root, "tmp-memcheck")), false)
		})
	}
	check("a PASS line cannot mask a nonzero child exit", () => {
		const root = fixture('console.log("PASS misleading");process.exitCode=7')
		const result = run(root)
		failed(result)
		assert.equal(result.report.results[0].code, 7)
		assert.equal(result.report.results[0].ok, false)
		unlocked(root)
	})
	check("a FAIL line cannot pass even with child exit zero", () => {
		const root = fixture('console.log("PASS first");console.log("FAIL deliberate")')
		const result = run(root)
		failed(result)
		assert.equal(result.report.results[0].code, 0)
		assert.equal(result.report.results[0].fail, 1)
		unlocked(root)
	})
	check("successful job warnings reach the terminal and final report", () => {
		const root = fixture('console.log("WARN source-growth src/App.vue needs review");console.log("PASS fixture")')
		const result = run(root)
		assert.equal(result.status, 0)
		assert.equal(result.report.ok, true)
		assert.match(result.output, /WARN source-growth src\/App.vue needs review/)
		assert.equal(result.report.warnings, 1)
		assert.equal(result.report.results[0].warnings, 1)
		assert.deepEqual(result.report.results[0].warningMessages, ["WARN source-growth src/App.vue needs review"])
		unlocked(root)
	})
	check("a timed-out child fails and its owned process is stopped", () => {
		// The fixture also expires on its own if a broken runner fails to stop it.
		const root = fixture('import{writeFileSync}from"node:fs";writeFileSync("child.pid",String(process.pid));console.log("PASS started");setTimeout(()=>{},4000)', 250)
		const result = run(root)
		failed(result)
		assert.equal(result.report.results[0].timedOut, true)
		const pidFile = path.join(root, "child.pid")
		if (existsSync(pidFile)) {
			const pid = Number(readFileSync(pidFile, "utf8"))
			assert.throws(() => process.kill(pid, 0), {code: "ESRCH"})
		}
		unlocked(root)
	})
	check("generated artifacts restore exact pre-existing dirty bytes", () => {
		const source = `import{mkdirSync,writeFileSync}from"node:fs";import path from"node:path";for(const name of ${JSON.stringify(artifactNames)}){const file=path.join("tmp-memcheck",name);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,"generated replacement")}console.log("PASS generated")`
		const root = fixture(source)
		const originals = seedArtifacts(root)
		const result = run(root)
		assert.equal(result.status, 0)
		assert.equal(result.report.complete, true)
		assert.equal(result.report.ok, true)
		assert.deepEqual(result.report.cleanupErrors, [])
		for (const [file, bytes] of originals) assert.deepEqual(readFileSync(file), bytes)
		unlocked(root)
	})
	check("unchanged artifacts are not rewritten during cleanup", () => {
		const root = fixture()
		const originals = seedArtifacts(root)
		const times = new Map([...originals.keys()].map(file => [file, statSync(file, {bigint: true}).mtimeNs]))
		const result = run(root)
		assert.equal(result.status, 0)
		for (const [file, bytes] of originals) {
			assert.deepEqual(readFileSync(file), bytes)
			assert.equal(statSync(file, {bigint: true}).mtimeNs, times.get(file))
		}
		unlocked(root)
	})
	check("newly generated protected artifacts are removed after the run", () => {
		const source = `import{mkdirSync,writeFileSync}from"node:fs";import path from"node:path";for(const name of ${JSON.stringify(artifactNames)}){const file=path.join("tmp-memcheck",name);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,"new generated artifact")}console.log("PASS generated")`
		const root = fixture(source)
		const result = run(root)
		assert.equal(result.status, 0)
		assert.equal(result.report.ok, true)
		for (const name of artifactNames) assert.equal(existsSync(path.join(root, "tmp-memcheck", name)), false)
		unlocked(root)
	})
	check("cleanup failure prevents an all-green final report", () => {
		const root = fixture('import{unlinkSync,mkdirSync}from"node:fs";unlinkSync("tmp-memcheck/chat-bundle.mjs");mkdirSync("tmp-memcheck/chat-bundle.mjs");console.log("PASS job completed")')
		seedArtifacts(root)
		const result = run(root)
		failed(result)
		assert.equal(result.report.results[0].ok, true)
		assert.ok(result.report.cleanupErrors.some(message => message.includes("chat-bundle.mjs")))
		assert.match(result.output, /FAIL run:/)
		assert.doesNotMatch(result.output, /PASS run:/)
		unlocked(root)
	})
	check("an existing lock remains untouched and no job runs", () => {
		const root = fixture('import{writeFileSync}from"node:fs";writeFileSync("unexpected-job","ran")')
		const lock = path.join(root, "tmp-memcheck/_regression-runner.lock")
		mkdirSync(path.dirname(lock), {recursive: true})
		const bytes = Buffer.from('{"pid":123,"owner":"pre-existing fixture"}\n')
		writeFileSync(lock, bytes)
		const result = run(root)
		assert.notEqual(result.status, 0)
		assert.equal(result.report, undefined)
		assert.deepEqual(readFileSync(lock), bytes)
		assert.equal(existsSync(path.join(root, "unexpected-job")), false)
	})
	console.log(`\n${passed} regression runner checks passed (isolated Node fixtures; no browser or application artifacts)`)
} finally {
	for (const root of fixtures) {
		// Each deletion target is the checked, absolute mkdtemp result under the
		// system temporary directory; no path comes from job output or user input.
		assert.equal(path.dirname(root), parent)
		assert.ok(path.basename(root).startsWith("nori-regression-selftest-"))
		// Never kill from a saved PID: it may have been reused by another process.
		// The timeout fixture is bounded, so exceptional cleanup needs no PID kill.
		rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
	}
}

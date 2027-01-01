import {spawnSync} from "node:child_process"
import path from "node:path"

const [, , action, ...args] = process.argv
const scripts = new Map([
	["build", "build-verified-apk.ps1"],
	["verify", "verify-apk.ps1"],
	["test", "test-apk-verification.ps1"],
])
const script = scripts.get(action)
if (!script) {
	console.error("Usage: node scripts/run-apk-command.mjs <build|verify|test> [arguments]")
	process.exitCode = 1
} else {
	const windows = process.platform === "win32"
	const executable = windows ? "powershell.exe" : "pwsh"
	const options = windows ? ["-ExecutionPolicy", "Bypass"] : []
	const forwarded = action === "build" ? args.map(arg => arg === "--online" ? "-Online" : arg) : args
	const child = spawnSync(executable, [
		"-NoProfile", "-NonInteractive", ...options,
		"-File", path.join(import.meta.dirname, script), ...forwarded,
	], {stdio: "inherit", windowsHide: true})
	if (child.error) {
		if (child.error.code === "ENOENT" && !windows) console.error("PowerShell 7 (pwsh) is required for APK commands. Install it and add it to PATH.")
		else console.error(`Cannot start ${executable}: ${child.error.message}`)
	}
	process.exitCode = child.status ?? 1
}

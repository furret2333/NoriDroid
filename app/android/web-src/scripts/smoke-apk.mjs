import {spawnSync} from "node:child_process"
import path from "node:path"

const usage = [
	"node scripts/smoke-apk.mjs build",
	"node scripts/smoke-apk.mjs verify <absolute-smoke.apk>",
	"node scripts/smoke-apk.mjs check-release <absolute-release.apk>",
	"Smoke builds require a cached Gradle distribution and local Android SDK.",
	"check-release checks only release identity and debugging flags. Use pnpm verify:apk for release verification.",
].join("\n")

const [action, apk, ...rest] = process.argv.slice(2)
if (["--help", "-h"].includes(action)) {
	console.log(usage)
} else if (rest.length || !(action === "build" && apk === undefined ||
	(["verify", "check-release"].includes(action) && apk && path.isAbsolute(apk) && /\.apk$/i.test(apk)))) {
	console.error(usage)
	process.exitCode = 2
} else {
	const windows = process.platform === "win32"
	const command = windows ? "powershell.exe" : "pwsh"
	const result = spawnSync(command, [
		"-NoProfile", "-NonInteractive", ...(windows ? ["-ExecutionPolicy", "Bypass"] : []),
		"-File", path.join(import.meta.dirname, "smoke-apk.ps1"), "-Action", action,
		...(apk ? ["-ApkPath", apk] : []),
	], {cwd: path.resolve(import.meta.dirname, ".."), stdio: "inherit", windowsHide: true})
	if (result.error) console.error("Could not start " + command + ". Check the PowerShell installation.")
	process.exitCode = result.status ?? 1
}

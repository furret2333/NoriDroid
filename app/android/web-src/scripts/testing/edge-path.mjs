import {accessSync, constants, statSync} from "node:fs"
import {homedir} from "node:os"
import path from "node:path"

const appPath = "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"

export function requireEdgeBinary() {
	const override = process.env.EDGE_BIN?.trim()
	const defaults = {
		win32: [
			"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
			"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
		],
		darwin: [path.join("/Applications", appPath), path.join(homedir(), "Applications", appPath)],
		linux: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"],
	}
	const candidates = override ? [path.resolve(override)] : defaults[process.platform] ?? []
	for (const candidate of candidates) {
		try {
			accessSync(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK)
			if (statSync(candidate).isFile()) return candidate
		} catch { /* Try the next standard location. */ }
	}
	if (override) throw new Error(`EDGE_BIN is not an executable file: ${override}`)
	throw new Error("Microsoft Edge not found. Install Edge or set EDGE_BIN to its executable path.")
}

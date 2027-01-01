// Local preparation only. A deployment must separately publish the verified files before the catalog.
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {copyFile, mkdir, readFile, realpath, rename, stat, writeFile} from "node:fs/promises"
import {dirname, join, resolve, sep} from "node:path"
import {pathToFileURL} from "node:url"

const validName = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) && !/\.(tmp|swap)$/.test(value)
const ensure = (ok, message) => { if (!ok) throw Error(message) }
async function digest(file) {
	const hash = createHash("sha256")
	for await (const chunk of createReadStream(file)) hash.update(chunk)
	return hash.digest("hex")
}
export async function publish(source, destination) {
	const root = await realpath(dirname(source))
	const input = JSON.parse(await readFile(source, "utf8"))
	ensure(Array.isArray(input.items) && input.items.length <= 128, "Invalid item list")
	const output = {schema: 1, items: []}
	const ids = new Set()
	await mkdir(destination, {recursive: true})
	for (const item of input.items) {
		const {id, kind, version, license, minVersionCode, status, dependencies = [], notes = ""} = item
		ensure(validName(id) && !ids.has(id) && validName(version), "Invalid or duplicate ID or version")
		ids.add(id)
		ensure(["model","voice","persona","sfx","bgm","scene"].includes(kind), "Unknown kind")
		ensure(!["sfx","bgm","scene"].includes(kind) || kind === id, "Use kind as ID for singleton packs")
		ensure(typeof license === "string" && license.trim() && license.length <= 240, "License required")
		ensure(Number.isSafeInteger(minVersionCode) && minVersionCode > 0, "Invalid minimum version")
		ensure(["available","withdrawn","import"].includes(status), "Invalid status")
		ensure(Array.isArray(dependencies) && dependencies.length <= 16 && dependencies.every(validName), "Invalid dependencies")
		ensure(typeof notes === "string" && notes.length <= 320, "Invalid notes")
		const record = {id, kind, version, license, minVersionCode, status, dependencies, notes}
		if (status === "available") {
			ensure(item.redistributable === true && !["voice","persona"].includes(kind), "Import-only or missing permission")
			const file = await realpath(resolve(root, item.file))
			ensure(file.startsWith(root + sep), "File outside source tree")
			const info = await stat(file)
			ensure(info.isFile() && info.size > 0 && info.size <= (kind === "scene" ? 6 : 256) * 1048576, "Invalid asset size")
			record.bytes = info.size
			record.sha256 = await digest(file)
			const directory = join(destination, "files", id, version)
			await mkdir(directory, {recursive: true})
			const target = join(directory, record.sha256)
			const temporary = target + ".part"
			await copyFile(file, temporary)
			ensure(await digest(temporary) === record.sha256, "Copy changed while staging")
			await rename(temporary, target)
		}
		output.items.push(record)
	}
	const active = new Map(output.items.filter(row => row.status === "available").map(row => [row.id, row]))
	const checked = new Set()
	function check(id, chain = []) {
		if (checked.has(id)) return
		ensure(active.has(id) && !chain.includes(id), "Missing or cyclic dependency")
		active.get(id).dependencies.forEach(child => check(child, [...chain, id]))
		checked.add(id)
	}
	for (const id of active.keys()) check(id)
	const data = JSON.stringify(output)
	ensure(Buffer.byteLength(data) <= 262144, "Catalog too large")
	const file = join(destination, "catalog.json")
	await writeFile(file + ".part", data)
	try { await copyFile(file, file + ".previous") } catch (error) { if (error.code !== "ENOENT") throw error }
	await rename(file + ".part", file)
	return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	if (process.argv.length !== 4) throw Error("Usage: node publish.mjs source/catalog.json public-dir")
	await publish(process.argv[2], process.argv[3])
}

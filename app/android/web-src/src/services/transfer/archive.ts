// Transfer documents contain only selected application records. Keep file I/O in the Android picker.
export type Entry = {name: string; raw: string}
type ManifestRow = Entry & {size: number; digest: string; references: string[]}
// References help to verify provenance. A missing original does not invalidate an independent copy.
export function references(item: Entry): string[] {
	if (item.name === "chat-bookmarks.json" || item.name === "memory.json") return ["chat.json"]
	if (item.name === "continuation.json") {
		const source = JSON.parse(item.raw)?.meta?.source
		if (source?.kind === "message" || (source?.kind === "artwork" && source.version?.startsWith("caption:"))) return ["chat.json"]
		if (source?.kind === "radio") return ["episode." + source.id]
	}
	return []
}
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", {fatal: true})
const maxChars = 48_000_000

// 音频先转为 base64，口令备份还会再编码一次。先按下界拒绝过大的批次，避免把所有音频读进内存后才报错。
export function checkAudioSize(encodedChars: number, encrypted: boolean) {
	const minimum = encrypted ? Math.ceil(encodedChars / 3) * 4 : encodedChars
	if (!Number.isSafeInteger(minimum) || minimum < 0 || minimum >= maxChars) {
		throw Error("本批音频过大，请分批导出或取消音频")
	}
}

export function base64(bytes: Uint8Array) {
	let part = ""
	for (let i = 0; i < bytes.length; i += 8192) part += String.fromCharCode(...bytes.subarray(i, i + 8192))
	return btoa(part)
}
export function binary(value: string) {
	const text = atob(value)
	const data = new Uint8Array(text.length)
	for (let i = 0; i < data.length; i++) data[i] = text.charCodeAt(i)
	return data
}
async function keyFor(password: string, salt: Uint8Array) {
	const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"])
	return crypto.subtle.deriveKey({name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000}, material,
		{name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"])
}
async function checksum(raw: string) {
	const bytes = encoder.encode(raw)
	return {size: bytes.byteLength, digest: base64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))}
}
export async function pack(rows: Entry[], password: string) {
	if (!rows.length) throw Error("没有选择可用的资料")
	if (rows.length > 2000 || new Set(rows.map(item => item.name)).size !== rows.length) throw Error("备份条目过多或重名，请重新选择")
	const entries: ManifestRow[] = []
	for (const item of rows) entries.push({...item, references: references(item), ...await checksum(item.raw)})
	const payload = JSON.stringify({kind: "NoriDroid", version: 1, created: Date.now(), entries})
	if (payload.length > maxChars) throw Error("本批资料过大，请分批导出或取消音频")
	if (!password) return payload
	if (password.length < 10) throw Error("备份口令至少需要 10 个字符")
	const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12))
	const encoded = encoder.encode(payload)
	if (encoded.length * 4 / 3 + 256 > maxChars) throw Error("加密备份过大，请分批导出或取消音频")
	const data = await crypto.subtle.encrypt({name: "AES-GCM", iv}, await keyFor(password, salt), encoded)
	return JSON.stringify({kind: "NoriDroid-locked", version: 1, iv: base64(iv), salt: base64(salt), data: base64(new Uint8Array(data))})
}
export async function unpack(raw: string, password: string) {
	if (raw.length > maxChars) throw Error("备份过大")
	let file
	try { file = JSON.parse(raw) } catch { throw Error("无法读取备份，请选择完整的 NoriDroid 备份文件") }
	if (file?.kind === "NoriDroid-locked" && file.version === 1) {
		try {
			const iv = binary(file.iv), salt = binary(file.salt)
			if (iv.length !== 12 || salt.length !== 16) throw Error()
			const bytes = await crypto.subtle.decrypt({name: "AES-GCM", iv},
				await keyFor(password, salt), binary(file.data))
			file = JSON.parse(decoder.decode(bytes))
		} catch { throw Error("口令不对或加密文件损坏，未更改本机数据") }
	}
	if (file?.kind !== "NoriDroid" || file.version !== 1 || !Array.isArray(file.entries) ||
		!file.entries.length || file.entries.length > 2000 || !Number.isFinite(file.created)) {
		throw Error("请选择完整的 NoriDroid 备份。仅复制下载目录会缺失电台节目、音频、进度和本机阅读记录。")
	}
	const seen = new Set<string>()
	for (const entry of file.entries as ManifestRow[]) {
		if (!entry || typeof entry.name !== "string" || seen.has(entry.name) || typeof entry.raw !== "string") throw Error("清单损坏或有重名记录")
		seen.add(entry.name)
		const {size, digest} = await checksum(entry.raw)
		if (size !== entry.size || digest !== entry.digest) throw Error("备份内容校验失败")
	}
	return {rows: file.entries as Entry[], date: file.created as number}
}
interface Documents {
	append(offset: number, part: string): boolean
	choose(id: string, save: boolean): boolean
	chooseOpml(id: string, save: boolean): boolean
	chunk(offset: number): string
	abandon(id: string): void
	clear(): void
}
const host = () => window as Window & {NoriTransfer?: Documents; __noriTransferDone?: (info: {id: string; error: string; length: number}) => void}
let ticket = 0
export async function chooseDocument(data?: string, signal?: AbortSignal, opml = false) {
	const win = host(), bridge = win.NoriTransfer
	if (!bridge) throw Error("需要 Android 主窗口的系统文件选择器")
	if (win.__noriTransferDone) throw Error("请先完成上次文件选择")
	if (data && data.length > maxChars) throw Error("单份备份过大，请分批导出")
	if (signal?.aborted) throw Error("操作已取消")
	const id = String(Date.now()) + "-" + (++ticket)
	let timer: ReturnType<typeof setTimeout> | undefined
	let cancel: (() => void) | undefined
	try {
		if (data) {
			for (let offset = 0; offset < data.length;) {
				let end = Math.min(data.length, offset + 98304)
				if (end < data.length && /[\uD800-\uDBFF]/.test(data[end-1])) end--
				if (!bridge.append(offset, data.slice(offset, end))) throw Error("生成备份失败，请分批导出")
				offset = end
			}
		}
		const size = await new Promise<number>((resolve, reject) => {
			cancel = () => reject(Error("操作已取消"))
			signal?.addEventListener("abort", cancel, {once: true})
			timer = setTimeout(() => reject(Error("文件选择或读写超时，请重试")), 180_000)
			win.__noriTransferDone = reply => {
				if (reply.id === id) reply.error ? reject(Error(reply.error)) : resolve(reply.length)
			}
			if (!(opml ? bridge.chooseOpml(id, data !== undefined) : bridge.choose(id, data !== undefined))) reject(Error("文件选择器正忙，请重试"))
		})
		if (!Number.isSafeInteger(size) || size < 0 || size > maxChars) throw Error("备份过大")
		let result = ""
		while (result.length < size) {
			const chunk = bridge.chunk(result.length)
			if (!chunk || result.length + chunk.length > size) throw Error("读取备份中断")
			result += chunk
		}
		return result
	} finally {
		clearTimeout(timer)
		if (cancel) signal?.removeEventListener("abort", cancel)
		delete win.__noriTransferDone
		bridge.abandon?.(id)
		bridge.clear()
	}
}

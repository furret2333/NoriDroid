import {readFileState} from "../chat"
import {readMemoryFileState} from "../memory/storage"
import {loadLibrary, loadAudio, radioDatabase} from "../radio/library"
import {restoreTape} from "../radio/materials"
import {formats, type Episode} from "../radio/program"
import {base64, type Entry} from "./archive"
import {display, focusSnapshot, portable, portableTopic, snapshotData} from "./merge"

export {display, portable} from "./merge"

export const files = {
	"chat.json": "聊天记录", "memory.json": "记忆与删除记录", "nori-diary.json": "日记",
	"chat-bookmarks.json": "收藏的回复", "continuation.json": "接续留言", "settings.json": "显示和声音偏好",
}
export type FileKey = keyof typeof files
export const native = () => (window as unknown as {NoriChat: {
	pomoStats(): string; pomoState(): string; pomoRestoreBackup(content: string): string
	restoreDisplay(expected: string, patch: string): string
}}).NoriChat

// 校验写入和撤销需要原始快照。只有显示设置和专注账本由原生端局部替换。
export function read(name: string) {
	if (Object.prototype.hasOwnProperty.call(files, name)) {
		const state = name === "memory.json" ? readMemoryFileState(name) : readFileState(name)
		if (state.status === "error") throw Error("本机文件不可读，请检查存储权限")
		if (state.status === "ok" && !state.content) throw Error("本机文件为空，已暂停迁移")
		if (name === "settings.json") return display(state.content)
		return state.content
	}
	if (name === "focus") {
		const stats = JSON.parse(native().pomoStats())
		if (stats?.ok === false || !stats?.days || stats.legacyImported !== true) throw Error("请先在专注页确认账本与存储授权")
		return focusSnapshot(JSON.stringify({kind: "nori-pomodoro", version: 1, stats}))
	}
	if (portable(name)) {
		const raw = localStorage.getItem(name)
		if (raw === "") throw Error("本机文件为空，已暂停迁移")
		return raw ?? ""
	}
	throw Error("未知数据项")
}
export interface Item {
	id: string; label: string; location: string; count?: number; size?: number; error?: string; note?: string
	audioChars?: number
	collect?: (audio: boolean) => Promise<Entry[]>
}
const size = (v: string) => new TextEncoder().encode(v).length
export const episodeKey = (id: string) => "episode." + id
const duration = (v: number) => Number.isFinite(v) && v >= 0
export function portableEpisode(episode: Episode): Episode {
	if (!episode || typeof episode.id !== "string" || !/^[\w.-]{1,120}$/.test(episode.id) ||
		typeof episode.format !== "string" || !Object.prototype.hasOwnProperty.call(formats, episode.format) ||
		![3,8,15].includes(episode.minutes) || typeof episode.title !== "string" || !episode.title.trim() ||
		!duration(episode.lastHeard) || !duration(episode.position) ||
		episode.inspiration !== undefined && typeof episode.inspiration !== "string" ||
		!Array.isArray(episode.chapters) || !episode.chapters.length || episode.chapters.length > 50 ||
		!episode.chapters.every(c => c && typeof c.text === "string" && typeof c.title === "string" && duration(c.seconds))) {
		throw Error("节目格式不兼容")
	}
	const {id, title, format, minutes, position, lastHeard, inspiration, source, tape} = episode
	const chapters = episode.chapters.map(({title,text,seconds}) => ({title,text,seconds}))
	return {id, title, format, minutes, chapters, position, lastHeard, inspiration, voiceKey: "",
		source: source === undefined ? undefined : portableTopic(source), tape: tape === undefined ? undefined : restoreTape(tape)}
}

// 一个只读事务同时取得稿件和所选章节，避免生成过程中取到不同版本的声音。
async function episodeAudio(item: Episode, original: string, withAudio: boolean): Promise<(Blob | undefined)[]> {
	const db = await radioDatabase()
	return new Promise((resolve, reject) => {
		const tx = db.transaction(withAudio ? ["episodes", "audio"] : ["episodes"], "readonly")
		const record = tx.objectStore("episodes").get(item.id)
		const chapters = item.chapters.map((chapter, i) =>
			withAudio && chapter.seconds ? tx.objectStore("audio").get([item.id, i]) : undefined)
		tx.oncomplete = () => {
			try {
				if (JSON.stringify(record.result) === original) return resolve(chapters.map(request => request?.result))
			} catch { /* 盘点后记录可能已经损坏。 */ }
			reject(Error("节目刚刚更新，请重新盘点"))
		}
		tx.onabort = () => reject(Error("节目音频读取失败，请重新盘点"))
	})
}
const radioLocation = "WebView · IndexedDB"
async function episodeItem(item: Episode): Promise<Item> {
	const episode = portableEpisode(item)
	const original = JSON.stringify(item)
	const id = episodeKey(episode.id)
	const missing: number[] = []
	const sizes: number[] = []
	let bytes = size(JSON.stringify(episode))
	for (const [index, chapter] of episode.chapters.entries()) {
		if (!chapter.seconds) continue
		const audio = await loadAudio(episode.id, index)
		sizes[index] = audio?.size ?? 0
		if (audio?.size) bytes += audio.size
		else missing.push(index + 1)
	}
	return {id, label: "电台 · " + episode.title, count: episode.chapters.length, location: radioLocation, size: bytes,
		audioChars: sizes.reduce((n, size) => n + Math.ceil(size / 3) * 4, 0),
		note: missing.length ? "缺少第 " + missing.join("、") + " 章音频，将作为待配音章节导出" : "节目和稿件可能含私人选材",
		collect: async withAudio => {
			const blobs = await episodeAudio(item, original, withAudio)
			const copy = portableEpisode(item)
			const audio: Record<string, string> = {}
			for (const [index, chapter] of copy.chapters.entries()) {
				const blob = blobs[index]
				if (withAudio && chapter.seconds && (blob?.size ?? 0) !== sizes[index]) throw Error("节目音频已变化，请重新盘点")
				if (blob?.size) audio[index] = base64(new Uint8Array(await blob.arrayBuffer()))
				else chapter.seconds = 0
			}
			if (copy.chapters.some(c => !c.seconds)) copy.position = 0
			return [{name: id, raw: JSON.stringify({episode: copy, audio})}]
		}}
}

export async function inventory() {
	const rows: Item[] = []
	function scan(id: string, label: string, location: string, keys: () => string[], count: (data: any) => number) {
		try {
			const names = keys()
			const originals = names.map(name => ({name, raw: read(name)}))
				.filter(row => row.raw && !(row.name === "settings.json" && row.raw === "{}"))
			const exported = originals.map(({name, raw}) => ({name, raw: snapshotData(name, raw)}))
			const total = exported.reduce((n, entry) => n + count(JSON.parse(entry.raw)), 0)
			rows.push({id, label, location, count: total, size: exported.reduce((n, e) => n + size(e.raw), 0),
				collect: exported.length ? async () => {
					try {
						if (JSON.stringify(keys()) === JSON.stringify(names) && originals.every(entry => read(entry.name) === entry.raw)) {
							return exported.map(row => ({...row}))
						}
					} catch { /* 不把损坏文件的 JSON 片段带到错误提示。 */ }
					throw Error(label + "已变化或无法读取，请重新盘点")
				} : undefined})
		} catch (e) {
			const message = e instanceof Error && /^(本机文件|请先|记忆版本|数据版本|备份)/.test(e.message) ?
				e.message : "资料无法读取或格式不兼容，已跳过"
			rows.push({id, label, location, error: message})
		}
	}
	for (const [name, label] of Object.entries(files)) {
		scan(name, label, "Download/NoriDroid", () => [name], data => {
			const count = name === "chat.json" ? data.msgs.length : name === "memory.json" ? data.memories.length :
				name === "nori-diary.json" ? data.entries.length : name === "chat-bookmarks.json" ? data.items.length :
				name === "continuation.json" ? Number(!!data.note) : Object.keys(data).length
			if (!Number.isSafeInteger(count)) throw Error("数据格式无法识别")
			return count
		})
	}
	scan("focus", "专注记录", "原生私有账本 · 按天", () => ["focus"], data => Object.keys(data.stats.days).length)
	const group = (prefix: string) => () => Object.keys(localStorage).filter(k => k.startsWith(prefix) && portable(k)).sort()
	scan("reading", "关注、收藏与追帖", "WebView 本机记录", group("radio."), data => Array.isArray(data) ? data.length : 1)
	if (group("nori.")().length) scan("character", "旧版角色资料", "仅用于备份", group("nori."), () => 1)
	try {
		const library = await loadLibrary()
		if (!library.length) rows.push({id: "radio", label: "电台节目", location: radioLocation, count: 0, size: 0})
		for (const [index, episode] of library.entries()) {
			try { rows.push(await episodeItem(episode)) }
			catch {
				rows.push({id: "damaged-" + index, label: "电台节目 " + (index + 1), location: radioLocation,
					error: "节目、选材或音频无法读取，已跳过"})
			}
		}
	} catch { rows.push({id: "radio", label: "电台节目", location: radioLocation, error: "读取电台档案或章节失败"}) }
	return rows
}

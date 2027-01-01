import {catalogName, compareEpisode, recordConflicts} from "./comparison"
import {compareAndWriteFile} from "../chat"
import {commitMemorySnapshot} from "../memory/storage"
import {EMPTY_MEMORY_STORE} from "../memory/core"
import {loadLibrary, radioDatabase} from "../radio/library"
import type {Episode} from "../radio/program"
import {binary, references, type Entry} from "./archive"
import {read, native, display, files, portable, portableEpisode, episodeKey, type FileKey} from "./inventory"
import {mergeData, memoryUndo} from "./merge"
import {checkpoint, type Change, type Recovery} from "./journal"

const empty: Record<string,string> = {
	"chat.json": '{"v":1,"cutoff":0,"msgs":[]}', "chat-bookmarks.json": '{"version":1,"items":[]}',
	"continuation.json": '{"v":1,"note":null}', "nori-diary.json": '{"schemaVersion":1,"revision":0,"entries":[],"suppressed":{}}',
	"memory.json": JSON.stringify(EMPTY_MEMORY_STORE),
}
function parseEpisode(name: string, raw: string) {
	const payload = JSON.parse(raw) as {episode: Episode; audio: Record<string,string>}
	const episode = portableEpisode(payload.episode)
	const audio = payload.audio
	if (episodeKey(episode.id) !== name || !audio || Array.isArray(audio) || typeof audio !== "object" ||
		Object.keys(audio).length !== episode.chapters.filter(c => c.seconds > 0).length) throw Error("节目格式不兼容")
	for (const [index, chapter] of episode.chapters.entries()) {
		if (chapter.seconds && (typeof audio[index] !== "string" || !binary(audio[index]).length)) throw Error("节目存在缺失音频")
	}
	return {episode, audio}
}
async function setEpisode(step: Change, undo: boolean) {
	const {episode, audio} = parseEpisode(step.name, step.after)
	const db = await radioDatabase()
	return new Promise<void>((resolve, reject) => {
		const tx = db.transaction(["episodes","audio"], "readwrite")
		const records = tx.objectStore("episodes"), sounds = tx.objectStore("audio")
		tx.oncomplete = () => resolve()
		tx.onabort = () => reject(Error("节目已变化或空间不足，已取消该节目写入"))
		if (undo) {
			const check = records.get(episode.id)
			check.onsuccess = () => {
				if (JSON.stringify(check.result) !== JSON.stringify(episode)) { tx.abort(); return }
				records.delete(episode.id)
				sounds.delete(IDBKeyRange.bound([episode.id, 0], [episode.id, Infinity]))
			}
		} else {
			records.add(episode)
			episode.chapters.forEach((c, i) => {
				if (c.seconds) sounds.add(new Blob([binary(audio[i])], {type: "audio/mpeg"}), [episode.id,i])
			})
		}
	})
}
function label(name: string) {
	if (Object.prototype.hasOwnProperty.call(files,name)) return files[name as FileKey]
	if (name === "focus") return "专注记录"
	if (name.startsWith("episode.")) return "电台节目"
	if (name.startsWith("nori.character.")) return "旧版角色资料"
	if (portable(name)) return name.includes("thread.") ? "追帖 " + name.split(".").pop() : "电台偏好与收藏"
	return "未知项目"
}
export async function preview(rows: Entry[]) {
	const changes: Change[] = []
	let library: Episode[] | undefined
	let threads = Object.keys(localStorage).filter(key => key.startsWith("radio.reading.v1.thread.")).length
	for (const {name, raw} of rows) {
		if (name === catalogName) continue
		const change: Change = {name, label: label(name), note: "", before: "", after: ""}
		changes.push(change)
		try {
			if (name.startsWith("episode.")) {
				const data = parseEpisode(name, raw)
				change.label += " · " + data.episode.title
				library ??= await loadLibrary()
				change.details = compareEpisode(data.episode, library)
				if (library.some(item => item.id === data.episode.id)) change.note = "节目 ID 已存在，保留本机版本"
				else {
					change.after = JSON.stringify(data)
					if (library.some(item => item.title === data.episode.title)) {
						change.conflict = true
						change.note = "默认保留本机节目，勾选可另存一份"
					}
				}
			} else {
				const current = read(name)
				let next = mergeData(name, current, raw)
				change.details = recordConflicts(name, current, raw)
				if (!current && name.includes(".thread.")) {
					if (threads >= 50) throw Error("追帖容量不足")
					threads++
				}
				if (name === "settings.json") {
					const local = JSON.parse(current), incoming = JSON.parse(display(raw))
					const conflicts = Object.keys(incoming).filter(k => k in local && local[k] !== incoming[k])
					if (conflicts.length) {
						change.conflict = true
						change.note = "勾选将替换 " + conflicts.length + " 项已有偏好 · " + conflicts.join("、")
						next = JSON.stringify({...local, ...incoming})
					}
				}
				if (comparable(name,next) === comparable(name,current)) change.note = "相同或冲突，保留本机版本"
				else { change.before = current; change.after = next }
			}
			if (change.after && !change.conflict) change.note = change.before ? "合并，优先保留本机资料" : "新增"
			if (change.after && references({name, raw}).some(key => !rows.some(row => row.name === key))) {
				change.note += "。备份未包含对应来源，部分引用可能无法核对"
			}
		} catch (error) {
			change.after = ""
			const reason = error instanceof Error && /^(记忆|追帖|本机|请先|节目|合并|数据版本|备份|无法)/.test(error.message) ? error.message : "请核对版本、容量、权限和资料完整性"
			change.note = "无法恢复 · " + reason
		}
	}
	return changes
}
const comparable = (name: string, raw: string) => {
	if (!raw) return ""
	const value = JSON.parse(raw)
	if (name === "focus") { delete value.stats.lastEventSeq; delete value.stats.legacyImported }
	if (name === "settings.json") return JSON.stringify(Object.entries(value).sort())
	return JSON.stringify(value)
}
async function write(step: Change, undo: boolean, retry: boolean) {
	const {name, before, after} = step
	if (name.startsWith("episode.")) {
		const current = (await loadLibrary()).find(row => episodeKey(row.id) === name)
		if (retry && (undo ? !current : JSON.stringify(current) === JSON.stringify(parseEpisode(name, after).episode))) return
		await setEpisode(step, undo)
		return
	}
	const current = read(name)
	const expected = undo ? after : before
	const next = undo ? (step.rollback || before || empty[name] || "") : after
	const same = (raw: string) => comparable(name, raw) === comparable(name, current)
	if (retry && same(next)) return
	if (!same(expected)) throw Error(step.label + "在预览后已变化，已保留新的本机内容")
	let ok = false
	if (portable(name)) {
		if (next) localStorage.setItem(name, next)
		else localStorage.removeItem(name)
		ok = true
	} else if (name === "focus") {
		if (JSON.parse(native().pomoState()).phase !== "idle") throw Error("请先结束计时")
		ok = JSON.parse(native().pomoRestoreBackup(next)).ok === true
	} else if (name === "settings.json") {
		ok = native().restoreDisplay(current, next) === "ok"
	} else if (name === "memory.json") {
		ok = commitMemorySnapshot(current, next) === "ok"
	} else ok = compareAndWriteFile(name, current, next) === "ok"
	if (!ok || comparable(name, read(name)) !== comparable(name, next)) throw Error(step.label + "未能确认写入，请检查空间和权限")
}

// Validate the whole selection before publishing the first checkpoint. The individual
// writes still recheck at their own store boundary.
export async function verifyPreview(steps: Change[]) {
	let library: Episode[] | undefined
	for (const step of steps) {
		if (step.name.startsWith("episode.")) {
			library ??= await loadLibrary()
			const episode = parseEpisode(step.name, step.after).episode
			if (library.some(item => item.id === episode.id) ||
				JSON.stringify(compareEpisode(episode, library)) !== JSON.stringify(step.details)) {
				throw Error("节目已变化，请重新预检")
			}
		} else if (read(step.name) !== step.before) throw Error(step.label + "已变化，请重新预检")
	}
}

// Record intent before each store boundary. A completed step can be replayed after process death.
export async function restore(journal: Recovery, undo: boolean, busy: () => boolean) {
	if (busy()) throw Error("请先保存草稿，等待对话、朗读和节目任务结束")
	if (journal.phase === "undo" && !undo) throw Error("上次回退中断，请先继续回退")
	if (undo && journal.phase !== "undo") {
		if (journal.pending) {
			const step = journal.steps[journal.cursor]
			const written = step.name.startsWith("episode.")
				? (await loadLibrary()).some(e => episodeKey(e.id) === step.name && JSON.stringify(e) === JSON.stringify(parseEpisode(step.name, step.after).episode))
				: comparable(step.name, read(step.name)) === comparable(step.name, step.after)
			if (written) journal.cursor++
		}
		journal.phase = "undo"
		journal.pending = false
	}
	while (undo ? journal.cursor > 0 : journal.cursor < journal.steps.length) {
		if (busy()) throw Error("有新的任务开始或已离开页面，已暂停恢复")
		const step = journal.steps[undo ? journal.cursor - 1 : journal.cursor]
		const retry = journal.pending
		if (undo && step.name === "memory.json" && !step.rollback) step.rollback = memoryUndo(step.before, step.after)
		journal.pending = true
		await checkpoint(journal)
		if (busy()) throw Error("有新的任务开始，已暂停恢复")
		await write(step, undo, retry)
		journal.cursor += undo ? -1 : 1
		journal.pending = false
		await checkpoint(journal)
	}
	journal.phase = "done"
	await checkpoint(undo ? null : journal)
}

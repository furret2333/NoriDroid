import type {Episode} from "../radio/program"
import type {Entry} from "./archive"

export const catalogName = "radio-inventory.v1"
export function omittedPrograms(rows: Entry[]) {
	const manifest = rows.find(row => row.name === catalogName)
	if (!manifest) return ["没有旧机清单，无法列出具体遗漏的节目。"]
	const list = JSON.parse(manifest.raw)
	if (!Array.isArray(list) || list.length > 2000 || list.some(item =>
		!/^episode\.[\w.-]{1,120}$/.test(item?.id) || typeof item.label !== "string" || item.label.length > 500)) {
		throw Error("备份节目清单不可读")
	}
	const present = new Set(rows.map(row => row.name))
	return list.filter(item => !present.has(item.id)).map(item => "未打包 · " + item.label)
}

export function compareEpisode(incoming: Episode, library: Episode[]) {
	const notes: string[] = []
	const silent = incoming.chapters.flatMap((c, i) => c.seconds ? [] : [i + 1])
	if (silent.length) notes.push("备份无音频 · 第 " + silent.join("、") + " 章")
	for (const local of library) {
		const sameId = local.id === incoming.id
		if (!sameId && local.title !== incoming.title) continue
		const lines = (item: Episode) => Array.isArray(item.chapters) ?
			item.chapters.map(c => JSON.stringify([c?.title, c?.text])) : []
		const a = lines(local), b = lines(incoming)
		const changed = Array.from({length: Math.max(a.length,b.length)}, (_, i) => i)
			.filter(i => a[i] !== b[i]).map(i => i + 1)
		notes.push((sameId ? "同 ID" : "同名不同 ID") + " · 本机《" + local.title + "》" +
			a.length + " 章，备份 " + b.length + " 章" +
			(changed.length ? "，第 " + changed.join("、") + " 章稿件不同" : "，章节稿件相同"))
	}
	return notes
}

export function recordConflicts(name: string, local: string, incoming: string): string[] {
	if (!local || local === incoming) return []
	const a = JSON.parse(local), b = JSON.parse(incoming)
	type RecordRow = {messageId?: string; segment?: number; id?: string; date?: string; content?: string; text?: string; revision?: number}
	const key = (row: RecordRow) => name === "chat-bookmarks.json" ? row.messageId + "/" + row.segment : row.id ?? row.date
	const rows = (data: {msgs: RecordRow[]; entries: RecordRow[]; items: RecordRow[]}): RecordRow[] => {
		switch (name) {
			case "chat.json": return Array.isArray(data) ? data : data.msgs
			case "nori-diary.json": return data.entries
			case "chat-bookmarks.json": return data.items
			default: return []
		}
	}
	const labels = new Map(rows(a).map(row => [key(row), row]))
	const excerpt = (row: RecordRow) => String(row.content ?? row.text ?? "").slice(0, 60)
	return rows(b).flatMap(row => {
		const old = labels.get(key(row))
		if (!old || !key(row) || (old.content === row.content &&
			old.text === row.text && old.revision === row.revision)) return []
		return [key(row) + " · 本机「" + excerpt(old) + "」 / 备份「" + excerpt(row) + "」"]
	})
}

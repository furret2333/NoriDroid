import {files, portable} from "./inventory"

export type Change = {
	name: string; label: string; before: string; after: string; note: string
	rollback?: string; conflict?: boolean; details?: string[]
}
export type Recovery = {created: number; steps: Change[]; cursor: number; phase: "apply" | "undo" | "done"; pending: boolean}

export function readableJournal(value: Recovery): boolean {
	if (!value || !Number.isSafeInteger(value.created) || !Array.isArray(value.steps) ||
		value.steps.length === 0 || value.steps.length > 2000 || !Number.isSafeInteger(value.cursor) ||
		value.cursor < 0 || value.cursor > value.steps.length || typeof value.pending !== "boolean" ||
		!["apply","undo","done"].includes(value.phase)) return false
	if (value.phase === "done" && (value.pending || value.cursor !== value.steps.length)) return false
	if (value.pending && (value.phase === "undo" ? value.cursor === 0 : value.cursor === value.steps.length)) return false
	const names = new Set<string>()
	for (const step of value.steps) {
		if (!step || typeof step.name !== "string" || names.has(step.name) || typeof step.before !== "string" ||
			typeof step.after !== "string" || !step.after || typeof step.label !== "string" || typeof step.note !== "string" ||
			(step.rollback !== undefined && (step.name !== "memory.json" || typeof step.rollback !== "string" || !step.rollback))) return false
		if (!Object.prototype.hasOwnProperty.call(files, step.name) && !portable(step.name) &&
			step.name !== "focus" && !/^episode\.[\w.-]{1,120}$/.test(step.name)) return false
		names.add(step.name)
	}
	return true
}
let db: Promise<IDBDatabase> | undefined
const open = () => db ??= new Promise<IDBDatabase>((resolve, reject) => {
	const req = indexedDB.open("nori-restore-v1", 1)
	let failed = false
	req.onupgradeneeded = () => req.result.createObjectStore("journal")
	req.onsuccess = () => {
		const store = req.result
		if (failed) { store.close(); return }
		store.onversionchange = () => { store.close(); db = undefined }
		resolve(store)
	}
	const fail = () => {
		if (failed) return
		failed = true
		db = undefined
		reject(Error("恢复记录无法打开，请检查剩余空间并关闭其他窗口"))
	}
	req.onerror = fail
	req.onblocked = fail
})
export async function checkpoint(data?: Recovery | null): Promise<Recovery | undefined> {
	if (data && !readableJournal(data)) throw Error("恢复步骤不完整，请重新预检")
	const store = await open()
	return new Promise((resolve, reject) => {
		const tx = store.transaction("journal", data === undefined ? "readonly" : "readwrite")
		const journal = tx.objectStore("journal")
		const request = data === undefined ? journal.get("last") : data ? journal.put(data, "last") : journal.delete("last")
		tx.oncomplete = () => {
			const result = data === undefined ? request.result : undefined
			if (result !== undefined && !readableJournal(result)) reject(Error("恢复记录损坏，已停止写入"))
			else resolve(result)
		}
		tx.onabort = () => reject(Error("恢复进度未保存，请检查本机空间"))
	})
}

// Opening a new settings page must not start a second restore while the previous write unwinds.
let active = false
export async function withTransfer(task: () => Promise<void>) {
	if (active) throw Error("上一项操作仍在收尾，请稍后重新盘点")
	active = true
	try { await task() } finally { active = false }
}

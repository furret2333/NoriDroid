import {toRaw} from "vue"
import type {Episode} from "./program"

let connection: Promise<IDBDatabase> | undefined
const database = () => connection ??= new Promise<IDBDatabase>((resolve, reject) => {
	const request = indexedDB.open("nori-radio-v1", 1)
	request.onupgradeneeded = () => {
		request.result.createObjectStore("episodes", {keyPath: "id"})
		request.result.createObjectStore("audio")
	}
	let failed = false
	request.onsuccess = () => {
		const db = request.result
		if (failed) { db.close(); return }
		db.onversionchange = () => { db.close(); connection = undefined }
		resolve(db)
	}
	const fail = () => {
		if (failed) return
		failed = true
		connection = undefined
		reject(Error("无法打开本机电台档案，请检查空间并关闭其他窗口"))
	}
	request.onerror = fail
	request.onblocked = fail
})
const transaction = async <Result>(stores: string[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => IDBRequest<Result>) => {
	const tx = (await database()).transaction(stores, mode)
	return new Promise<Result>((resolve, reject) => {
		const request = run(tx)
		tx.oncomplete = () => resolve(request.result)
		tx.onabort = () => reject(tx.error || Error("电台档案未保存，请检查剩余空间"))
	})
}
export const loadLibrary = (): Promise<Episode[]> => transaction(["episodes"], "readonly", tx => tx.objectStore("episodes").getAll())
export const saveEpisode = (episode: Episode, audio?: {index: number; blob: Blob}) => transaction(audio ? ["episodes", "audio"] : ["episodes"], "readwrite", tx => {
	if (audio) tx.objectStore("audio").put(audio.blob, [episode.id, audio.index])
	return tx.objectStore("episodes").put(toRaw(episode))
})
export const loadAudio = (id: string, index: number): Promise<Blob | undefined> => transaction(["audio"], "readonly", tx => tx.objectStore("audio").get([id, index]))
export const deleteEpisode = (id: string) => transaction(["episodes", "audio"], "readwrite", tx => {
	tx.objectStore("audio").delete(IDBKeyRange.bound([id, 0], [id, Infinity]))
	return tx.objectStore("episodes").delete(id)
})

export {database as radioDatabase}

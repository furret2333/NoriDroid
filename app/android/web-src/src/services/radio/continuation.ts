import {textFingerprint} from "../memory/evidence"
import type {ContinuationSource} from "../chat/continuation"
import {radioDatabase} from "./library"
import type {Episode} from "./program"

// 章节位置与文稿共同定版。播放、补配音和其他章节更新不会使这一章失效。
export function radioChapter(episode: Episode, index: number) {
	const chapter = episode?.chapters?.[index]
	if (!Number.isSafeInteger(index) || index < 0 || typeof episode?.id !== "string" || !episode.id || typeof episode.title !== "string" ||
		!episode.title.trim() || typeof chapter?.title !== "string" || typeof chapter.text !== "string" || !chapter.text.trim()) {
		throw Error("这一章还没有可用的稿件。")
	}
	const title = Array.from(episode.title.trim().replace(/\s+/g, " "))
	const name = title.slice(0, 60).join("") + (title.length > 60 ? "…" : "")
	const note = "聊聊电台《" + name + "》第 " + (index + 1) + " 章" + (episode.format === "小小剧场" ? "（虚构）" : "")
	const version = index + ":" + textFingerprint(JSON.stringify([episode.id, episode.format, episode.title, index, chapter.title, chapter.text]))
	const source: ContinuationSource = {kind: "radio", id: episode.id, version}
	return {note, source}
}

async function currentEpisode(id: string): Promise<Episode | undefined> {
	const db = await radioDatabase()
	return new Promise((resolve, reject) => {
		const tx = db.transaction(["episodes"], "readonly")
		const record = tx.objectStore("episodes").get(id)
		tx.oncomplete = () => resolve(record.result)
		tx.onabort = () => reject(Error("节目无法读取。"))
	})
}

/** 只从本机节目库重建简短说明，不缓存或发送正文。丢失、改稿、存储异常均不放行。 */
export async function verifyRadioChapter(source: ContinuationSource): Promise<string | null> {
	if (source.kind !== "radio" || !source.id || !/^\d+:\d+-[a-f0-9]+-[a-f0-9]+$/.test(source.version) ||
		typeof indexedDB === "undefined") return null
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const episode = await Promise.race([currentEpisode(source.id), new Promise<undefined>(resolve => {
			timer = setTimeout(() => resolve(undefined), 5000)
		})])
		if (!episode || episode.id !== source.id) return null
		const chapter = radioChapter(episode, Number(source.version.split(":")[0]))
		return source.version === chapter.source.version ? chapter.note : null
	} catch { return null }
	finally { clearTimeout(timer) }
}

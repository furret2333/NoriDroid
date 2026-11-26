import {compareAndWriteFile, readFileState} from "./index"

export interface ChatBookmark {
	messageId: string
	segment: number
	text: string
	ts: number
}

const file = "chat-bookmarks.json"
export const sameBookmark = (a: ChatBookmark, b: ChatBookmark): boolean =>
	a.messageId === b.messageId && a.segment === b.segment && a.text === b.text

function readBookmarks() {
	const state = readFileState(file)
	if (state.status === "error") throw new Error("收藏暂时读不到，请检查存储权限后重试。")
	const raw = state.content
	if (!raw) return {raw, items: [] as ChatBookmark[]}
	const data = JSON.parse(raw)
	if (data?.version !== 1 || !Array.isArray(data.items) || !data.items.every((b: ChatBookmark) =>
		b && typeof b.messageId === "string" && Number.isInteger(b.segment) && typeof b.text === "string" && Number.isFinite(b.ts))) {
		throw new Error("收藏文件格式无法识别，已保留原文件。")
	}
	return {raw, items: data.items as ChatBookmark[]}
}

export const listBookmarks = (): ChatBookmark[] => readBookmarks().items
export function setBookmark(item: ChatBookmark, saved: boolean): ChatBookmark[] {
	for (let attempt = 0; attempt < 3; attempt++) {
		const {raw, items} = readBookmarks()
		if (items.some(b => sameBookmark(b, item)) === saved) return items
		const next = saved ? [item, ...items] : items.filter(b => !sameBookmark(b, item))
		const result = compareAndWriteFile(file, raw, JSON.stringify({version: 1, items: next}))
		if (result === "ok") return next
		if (result === "error") break
	}
	throw new Error("收藏未保存，请检查存储权限后重试。")
}

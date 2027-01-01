import {evergreenTopics, fetchThread, isDiscussion, mergeTopics, topicKey, type FeedReply, type Topic} from "./feed"

export interface Segment {
	key: string
	topic: Topic
	version: string
	replies: Pick<FeedReply, "id" | "text" | "published">[]
}
export interface Tape {
	mode: "今日电台" | "周末磁带" | "同一件事的两面" | "私人来信" | "小小剧场"
	segments: Segment[]
	note: string
	redact: string
}

// 本地版本用于发现改稿，不能替代派发前对照原文。
function revision(lines: string[]) {
	let code = 2166136261
	const value = JSON.stringify(lines)
	for (let n = 0; n < value.length; n++) code = Math.imul(code ^ value.charCodeAt(n), 16777619)
	return code.toString(36)
}

export function segment(item: Topic, selection: readonly FeedReply[] = []): Segment {
	const topic = item?.url ? mergeTopics([item])[0] : evergreenTopics.find(t => t.title === item?.title)
	if (!topic || !Array.isArray(selection) || selection.length > 3 || new Set(selection.map(r => r?.id)).size !== selection.length ||
		selection.some(r => !r || !isDiscussion(topic) || r.topicId !== topic.id || typeof r.text !== "string" ||
			!r.text.trim() || r.text.length > 1600 || typeof r.id !== "string" || !/^[1-9]\d{0,14}$/.test(r.id) ||
			typeof r.published !== "string" || !Number.isFinite(Date.parse(r.published)))) throw Error("选段与原帖不匹配")
	const replies = selection.map(({id, text, published}) => ({id, text: text.slice(0, 1600), published}))
	const summary = topic.summary.slice(0, 420)
	const version = revision([topic.source, topic.url, topic.title, summary, topic.published, ...replies.flatMap(row => [row.id, row.text, row.published])])
	return {key: topicKey(topic), topic: {...topic, summary}, version, replies}
}

export function restoreTape(raw: Tape): Tape {
	if (!Array.isArray(raw?.segments) || raw.segments.length > 6 || typeof raw.note !== "string" ||
		typeof raw.redact !== "string" || !["今日电台", "周末磁带", "同一件事的两面", "私人来信", "小小剧场"].includes(raw.mode)) throw Error("草稿内容无法读取")
	const segments = raw.segments.map(item => {
		if (!item?.topic || !Array.isArray(item.replies)) throw Error("选段内容无法读取")
		const next = segment(item.topic, item.replies.map(r => ({...r, topicId: item.topic.id || ""})))
		if (item.version !== next.version || item.key !== next.key) throw Error("选段版本不符，请重新选材")
		return next
	})
	if (new Set(segments.map(row => row.key)).size !== segments.length) throw Error("草稿中有重复选材，请重新选择")
	return {mode: raw.mode, segments, note: raw.note.slice(0, 1200), redact: raw.redact.slice(0, 200)}
}

// 损坏的选材仅影响展示与续写。保留原始归档，已有音频仍然可以离线播放。
export function readableTape(raw?: Tape) {
	if (!raw) return
	try { return restoreTape(raw) } catch { return }
}

export function canProduce(tape: Tape) {
	const {segments, note, mode} = tape
	if (mode === "私人来信") return !!note.trim() && !segments.length
	if (mode === "同一件事的两面") return segments.length === 2
	return !!segments.length || !!note.trim()
}

export function maskNames(text: string, names: string) {
	for (const word of names.split(/[、,，\n]/).map(s => s.trim()).filter(Boolean)) text = text.split(word).join("某人")
	return text
}

// 只把用户在预览区看到的字段发到模型。回复 ID 和原文地址仅用于本机核对。
export function excerpt(item: Segment, redact: string) {
	const {source, title, summary, published} = item.topic
	return {
		出处: maskNames(source, redact), 原发布时间: published,
		标题: maskNames(title, redact),
		选段: maskNames(summary, redact),
		回复摘录: item.replies.map(r => maskNames(r.text, redact)),
	}
}

export function tapePrompt(tape: Tape) {
	return {形式: tape.mode, 附言: maskNames(tape.note, tape.redact), 选材: tape.segments.map(item => excerpt(item, tape.redact))}
}

// 存档中已有的成品可以离线播放。重新送出回复、主题内容之前，重新确认当前仍公开且与快照一致。
export async function verifyDiscussion(item: Segment, signal: AbortSignal) {
	if (!isDiscussion(item.topic) || !item.topic.id) return
	const {topic, replies} = await fetchThread(item.topic.id, signal)
	const mismatch = topic.title !== item.topic.title || topic.published !== item.topic.published ||
		topic.summary.slice(0, 420) !== item.topic.summary ||
		item.replies.some(saved => !replies.some(r => r.id === saved.id && r.published === saved.published && r.text === saved.text))
	if (mismatch) throw Error("原帖或选段已变化，请回到讨论重新选材")
}

// 模型给出的引号和楼层必须能核对。没有证据时只显示已确认的节选。
export function grounded(text: string, evidence: string[]) {
	if (!evidence.length) return text
	const quotes = [...text.matchAll(/[“「『"]([^”」』"\n]{2,})[”」』"]/g)]
	if (!quotes.some(match => !evidence.some(line => line.includes(match[1]))) &&
		!/(?:第\s*\d+\s*楼|(?:回复|楼层)\s*#?\d+|https?:\/\/)/i.test(text)) return text
	return "可核对的摘录：" + evidence.filter(Boolean).slice(0, 3).map(line => line.slice(0, 60)).join("；")
}

export type Citation = {segment: Segment; id: string; quote: string}

// Bind exact, unambiguous quoted passages only. Neither display order nor an AI-provided
// floor number identifies a reply.
export function citations(text: string, segments: readonly Segment[]): Citation[] {
	const result: Citation[] = []
	const quotes = new Set([...text.matchAll(/[“「『"]([^”」』"\n]{4,1600})[”」』"]/g)].map(m => m[1]))
	for (const quote of quotes) {
		const hits = segments.flatMap(segment => segment.replies.filter(r => r.text.includes(quote))
			.map(({id}) => ({segment, id, quote})))
		if (hits.length === 1 && !segments.some(s => s.topic.summary.includes(quote) || s.topic.title.includes(quote))) result.push(hits[0])
	}
	return result
}

export function locateCitation(link: Citation, topic: Topic, replies: readonly FeedReply[]) {
	const saved = link.segment
	try {
		const rebuilt = segment(saved.topic, saved.replies.map(r => ({...r, topicId: saved.topic.id || ""})))
		if (rebuilt.version !== saved.version || rebuilt.key !== saved.key) return
	} catch { return }
	const reply = saved.replies.find(r => r.id === link.id)
	if (!reply?.text.includes(link.quote) || !link.quote || !isDiscussion(topic) ||
		topicKey(topic) !== saved.key || topic.source !== saved.topic.source ||
		topic.published !== saved.topic.published) return
	const current = replies.find(r => r.topicId === topic.id && r.id === link.id)
	if (!current || current.text !== reply.text || current.published !== reply.published) return
	return current.id
}

import {compareAndWriteFileDetailed, loadChat, readFileState} from "./index"
import {sourceVersion, type ChatMsg} from "./history"
import {textFingerprint} from "../memory/evidence"
import {radioChapter, verifyRadioChapter} from "../radio/continuation"
import type {Episode} from "../radio/program"

const filename = "continuation.json"
export type ContinuationSource = {kind: "message" | "artwork" | "radio"; id: string; version: string}
type Status = "active" | "shelved" | "ended"
interface Metadata {
	revision: number
	status: Status
	created: number
	eligible: number
	initiator: "user"
	source?: ContinuationSource
}
export type ContinuationSnapshot = Readonly<{raw: string; note: string | null; meta?: Metadata}>
type Feedback = {feedback: string; draft?: string; resumed?: string}
const nextDay = (now: number) => {
	const date = new Date(now)
	date.setHours(24, 0, 0, 0)
	return date.getTime()
}
const validMeta = (m: Metadata) => m && Number.isSafeInteger(m.revision) && m.revision > 0 &&
	["active", "shelved", "ended"].includes(m.status) && Number.isFinite(m.created) &&
	Number.isFinite(m.eligible) && m.initiator === "user" && (!m.source ||
		(["message", "artwork", "radio"].includes(m.source.kind) &&
		typeof m.source.id === "string" && typeof m.source.version === "string"))

export const readContinuation = (): ContinuationSnapshot | {error: string} => {
	const state = readFileState(filename)
	if (state.status === "error") return {error: "无法读取接续留言，请检查存储权限后重试。"}
	try {
		const stored = state.status === "missing" ? {v: 1, note: null} : JSON.parse(state.content)
		if (stored.v !== 1 || (stored.note !== null && typeof stored.note !== "string") ||
			(stored.meta !== undefined && !validMeta(stored.meta))) throw new Error()
		return {raw: state.content, note: stored.note, meta: stored.meta}
	} catch { return {error: "接续留言格式异常，已保留原文件。"} }
}

/** 编辑器必须提交打开时的快照。相同文字的删后重建也是另一个版本。 */
export const commitContinuation = (base: ContinuationSnapshot, value: string | null,
	status: Status = "active", source?: ContinuationSource) => {
	const note = value === null ? null : value.trim()
	if (note !== null && (!note || note.length > 500)) return {status: "invalid"} as const
	const now = Date.now()
	const unchanged = note === base.note
	const meta: Metadata = {
		revision: (base.meta?.revision ?? 0) + 1, status, initiator: "user",
		created: unchanged && base.meta ? base.meta.created : now, eligible: nextDay(now),
		source: note ? source ?? (unchanged ? base.meta?.source : undefined) : undefined,
	}
	const raw = JSON.stringify({v: 1, note, meta})
	const result = compareAndWriteFileDetailed(filename, base.raw, raw)
	return result.status === "ok" ? {status: "ok", snapshot: {note, raw, meta}} as const : {status: result.status} as const
}

// Only an explicitly selected, persisted caption has an independently checkable source.
// Old timestamp-based artwork notes and local picks are text only.
export const singleUseArtwork: ContinuationSource = {kind: "artwork", id: "local", version: "text-only"}
const linkedArtwork = (source: ContinuationSource) => source.kind === "artwork" && source.version.startsWith("caption:")
function matchesArtwork(source: ContinuationSource) {
	try {
		return loadChat(false).some(m => m.id === source.id && m.role === "user" &&
			m.content.startsWith("[图片] ") && "caption:" + sourceVersion(m) === source.version)
	} catch { return false }
}
export function saveArtworkNote(message: ChatMsg): Feedback {
	const source: ContinuationSource = {kind: "artwork", id: message.id || "", version: "caption:" + sourceVersion(message)}
	if (!source.id || !matchesArtwork(source)) return {feedback: "图片说明已变化，请刷新后再试。"}
	return saveContinuationNote(message.content.slice(5), source)
}

const isActive = (state: ContinuationSnapshot, checkedRadio?: string) => {
	if (!state.note || (state.meta && state.meta.status !== "active")) return false
	const source = state.meta?.source
	// 同步的提醒和摘要没有机会核对 IndexedDB，不拿旧说明当作可用引用。
	if (source?.kind === "radio") return checkedRadio === textFingerprint(state.raw)
	if (source && linkedArtwork(source)) return matchesArtwork(source)
	if (source?.kind !== "message") return true
	try { return loadChat(false).some(m => m.id === source.id && sourceVersion(m) === source.version) }
	catch { return false }
}
/** 仅展开工具时核对来源，真正恢复时仍按原流程重新校验版本。 */
export async function canResumeContinuation(): Promise<boolean> {
	try {
		const state = readContinuation()
		if ("error" in state || !state.note?.trim()) return false
		const source = state.meta?.source
		if (source?.kind !== "radio") return isActive(state)
		return state.meta?.status === "active" && await verifyRadioChapter(source) === state.note
	} catch { return false }
}
export const peekContinuationNote = (): string | null => {
	const state = readContinuation()
	return "error" in state || !isActive(state) ? null : state.note
}
export const continuationFresh = (version: string, checkedRadio?: string): boolean => {
	const state = readContinuation()
	return !("error" in state) && isActive(state, checkedRadio) && textFingerprint(state.raw) === version
}

export const missingRadioChapter = "原节目已删除、章节有改动或暂时无法读取。请回到节目重新选择。"

// 取回按钮需要填入说明，撤回排队消息则必须保留用户改过的草稿。
let radioRequest = 0
export function radioResumeRequest(value: string) {
	const pending = /^radio:\d+:(.+)$/.exec(value)
	if (pending) return {version: pending[1], fill: true}
	const state = readContinuation()
	if (!("error" in state) && state.meta?.source?.kind === "radio" && textFingerprint(state.raw) === value) {
		return {version: value, fill: false}
	}
}

export async function checkedRadioNote(version: string): Promise<string | null> {
	const state = readContinuation()
	if ("error" in state || !state.note || state.meta?.status !== "active" ||
		state.meta.source?.kind !== "radio" || textFingerprint(state.raw) !== version) return null
	const note = await verifyRadioChapter(state.meta.source)
	const latest = readContinuation()
	return note === state.note && !("error" in latest) && latest.raw === state.raw ? note : null
}
const shownKey = "nori.chat.resume-shown.v1"
export const markContinuationShown = (state: ContinuationSnapshot) => {
	const version = textFingerprint(state.raw)
	if (!continuationFresh(version)) return
	try { localStorage.setItem(shownKey, version) } catch { /* 未持久化时仍可手动翻阅。 */ }
}
export const continuationLine = (state?: ContinuationSnapshot): string => {
	if (!state || !isActive(state) || !state.meta || Date.now() < state.meta.eligible) return ""
	try { if (localStorage.getItem(shownKey) === textFingerprint(state.raw)) return "" } catch { return "" }
	return "上次说好「" + state.note + "」。" + (/画|图|高光|配色|草稿/.test(state.note!) ?
		"要把新版给我看看吗？" : "想从这里继续吗？")
}

const writeContinuation = (note: string | null, confirmReplace = false, recalled?: string,
	source?: ContinuationSource, ending = false, state = readContinuation()): Feedback => {
	if ("error" in state) return {feedback: state.error}
	if (recalled && recalled !== textFingerprint(state.raw)) return {feedback: "留言已变更，没有清除。"}
	const changed = state.note !== note || (source && (source.id !== state.meta?.source?.id || source.version !== state.meta?.source?.version))
	if (confirmReplace && state.note && changed && !window.confirm("用这一条替换已有接续留言？")) {
		return {feedback: "已保留原留言。"}
	}
	const result = commitContinuation(state, note, ending ? "ended" : "active", source)
	if (result.status !== "ok") return {feedback: result.status === "conflict" ? "留言刚被另一窗口更改，请重试。" : "接续留言未能保存，请检查存储后重试。"}
	return {feedback: note ? "已留给下次。说“接着上次”可以取回。" : ending ? "上次的约定已结束。" : "接续留言已清除。", draft: ""}
}

export const saveContinuationNote = (text: string, source?: ContinuationSource): Feedback => {
	const note = text.trim()
	if (!note || note.length > 500) return {feedback: "接续留言限 1 到 500 字。"}
	return writeContinuation(note, true, undefined, source)
}

export async function saveRadioContinuation(episode: Episode, index: number): Promise<Feedback> {
	const state = readContinuation()
	if ("error" in state) return {feedback: state.error}
	try {
		const {note, source} = radioChapter(episode, index)
		if (await verifyRadioChapter(source) !== note) return {feedback: missingRadioChapter}
		return writeContinuation(note, true, undefined, source, false, state)
	} catch { return {feedback: "无法核对这一章，请稍后重试。"} }
}

export const createContinuationInput = () => {
	let recalled: string | undefined
	let recalledText: string | undefined
	return (text: string, fromButton = false, source?: ContinuationSource): Feedback | null => {
		const save = /^(?:(?:下次接着聊|给下次的自己留一句|下次接着)[：:]\s*|下次接着(?=[改读写看做学练画])|下次帮我(?=[改读写看做学练画]))([\s\S]*)$/u.exec(text)
		const resume = /^(?:接着上次|继续)[。！!]?$/u.test(text)
		const finish = text === "清除接续留言"
		const done = /^(?:已经改完|已经完成|写完了|做完了)了?[。！!]?(?:[，,]\s*(?:现在|接下来)(?:只想|想|要|先).+)?$/u.test(text)
		if (!save && !resume && !finish && !done) {
			if (text !== recalledText) recalled = undefined
			return null
		}
		const next = save?.[1].trim()
		if (save && (!next || next.length > 500)) return {feedback: "请留一句 1 到 500 字的接续留言。"}
		if (resume) {
			const state = readContinuation()
			if ("error" in state) return {feedback: state.error}
			if (state.note && state.meta?.status === "active" && state.meta.source?.kind === "radio") {
				recalled = textFingerprint(state.raw)
				recalledText = state.note
				return {feedback: "正在核对节目，核对后会填入节目名和章号。", resumed: "radio:" + (++radioRequest) + ":" + recalled}
			}
			const note = isActive(state) ? state.note : null
			recalled = note ? textFingerprint(state.raw) : undefined
			recalledText = note ?? undefined
			if (!note && !state.note && text.startsWith("继续")) return null
			return note ? {feedback: state.meta?.source?.kind === "artwork" ?
				"仅取回文字，原图未保存。需要看图时请在主窗口重新选择并确认。" : "这是上次的留言，可以修改后再发送。", draft: note, resumed: recalled} :
				{feedback: state.meta?.status === "shelved" ? "这条约定已搁置，可以在自习室书签恢复。" :
					state.note ? "原句已变化，无法核对。可在自习室修改或清除。" : "还没有接续留言。", draft: fromButton ? undefined : ""}
		}
		if (done && !recalled) {
			const state = readContinuation()
			if ("error" in state || !isActive(state) || !/[，,]/.test(text)) return null
			if (!window.confirm("结束上次的约定「" + state.note + "」并继续新话题吗？")) return {feedback: "原约定已保留。"}
			recalled = textFingerprint(state.raw)
		}
		const result = writeContinuation(next ?? null, !!save, done ? recalled : undefined, save ? source : undefined, done)
		recalled = undefined
		if (done && /[，,]/.test(text) && result.draft === "") return null
		return result
	}
}

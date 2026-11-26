import {compareAndWriteFileDetailed, readFileState} from "./index"

const filename = "continuation.json"
type Feedback = {feedback: string; draft?: string}

export const saveContinuationNote = (text: string): Feedback => {
	const note = text.trim()
	if (!note || note.length > 500) return {feedback: "接续留言限 1 到 500 字。"}
	return writeContinuation(note, true)
}

const readContinuation = () => {
	const state = readFileState(filename)
	if (state.status === "error") return {error: "无法读取接续留言，请检查存储权限后重试。"} as const
	try {
		const stored = state.status === "missing" ? {v: 1, note: null} : JSON.parse(state.content)
		if (stored.v !== 1 || (stored.note !== null && typeof stored.note !== "string")) throw new Error()
		return {raw: state.content, note: stored.note as string | null} as const
	} catch { return {error: "接续留言格式异常，已保留原文件。"} as const }
}

const writeContinuation = (note: string | null, confirmReplace = false, recalled?: string): Feedback => {
	const state = readContinuation()
	if ("error" in state) return {feedback: state.error!}
	if (recalled !== undefined && recalled !== state.note) return {feedback: "留言已变更，没有清除。"}
	if (confirmReplace && state.note && state.note !== note && !window.confirm("用这一条替换已有接续留言？")) {
		return {feedback: "已保留原留言。"}
	}
	const result = compareAndWriteFileDetailed(filename, state.raw, JSON.stringify({v: 1, note}))
	if (result.status !== "ok") return {feedback: result.status === "conflict" ? "留言刚被另一窗口更改，请重试。" : "接续留言未能保存，请检查存储后重试。"}
	return {feedback: note ? "已留给下次。说“接着上次”可以取回。" : "接续留言已清除。", draft: ""}
}

export const createContinuationInput = () => {
	let recalled: string | null = null
	return (text: string, fromButton = false): Feedback | null => {
		const save = /^(?:(?:下次接着聊|给下次的自己留一句|下次接着)[：:]\s*|下次接着(?=[改读写看做学练画]))([\s\S]*)$/u.exec(text)
		const resume = /^(?:接着上次|继续)[。！!]?$/u.test(text)
		const finish = text === "清除接续留言"
		const done = recalled !== null && /^(?:已经改完|已经完成|写完了|做完了)[。！!]?$/u.test(text)
		if (!save && !resume && !finish && !done) {
			if (text !== recalled) recalled = null
			return null
		}
		const next = save?.[1].trim()
		if (save && (!next || next.length > 500)) return {feedback: "请留一句 1 到 500 字的接续留言。"}
		if (resume) {
			const state = readContinuation()
			if ("error" in state) return {feedback: state.error!}
			const note = state.note
			recalled = note
			if (!note && text.startsWith("继续")) return null
			return note ? {feedback: "这是上次的留言，可以修改后再发送。", draft: note} : {feedback: "还没有接续留言。", draft: fromButton ? undefined : ""}
		}
		const result = writeContinuation(next ?? null, false, done ? recalled ?? undefined : undefined)
		recalled = null
		return result
	}
}

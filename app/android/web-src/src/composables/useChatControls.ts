import {computed, onBeforeUnmount, onMounted, reactive, ref, watch, type Ref} from "vue"
import {readSilence, replyStyle, silenceCommand, silenceKey, styleNames, type ReplyMode, type ReplyStyle} from "../services/chat/replyStyle"
import {checkedRadioNote, continuationFresh, missingRadioChapter, radioResumeRequest} from "../services/chat/continuation"
import {readReply, type ChatQuote} from "../services/chat/replySource"
import type {ChatRequestOptions} from "../services/chat"

export interface TurnControls {
	style: ReplyStyle
	quote?: ChatQuote
	resumed?: string
	checkedRadio?: string
}
export class ChangedContinuation extends Error {
	constructor(reason = "接续留言已变化，消息未发送。") { super(reason) }
}
export function checkTurn(turn: TurnControls) {
	if (readSilence() || !turn.style.text) throw new Error("已全局安静，消息未发送。")
	if (turn.resumed?.startsWith("radio:")) throw new ChangedContinuation("正在核对节目，请稍后再发送。")
	if (turn.resumed && !continuationFresh(turn.resumed, turn.checkedRadio)) throw new ChangedContinuation()
	if (turn.quote) readReply(turn.quote)
}

/** 输入确认与正式发出是两个时间点。使用同一份冻结的要求，再读跨窗口可撤销的权限。 */
export function guardTurn(options: ChatRequestOptions, turn: TurnControls, onFailure?: () => void): ChatRequestOptions {
	const verify = async (version: string) => {
		try {
			if (!await checkedRadioNote(version)) throw new ChangedContinuation(missingRadioChapter)
			checkTurn(turn)
		} catch (error) { onFailure?.(); throw error }
	}
	return {
		...options,
		prepareMessages: () => {
			try { checkTurn(turn) }
			catch (error) { onFailure?.(); throw error }
			if (turn.checkedRadio) {
				const version = turn.checkedRadio
				return verify(version).then(async () => {
					const prepared = options.prepareMessages!()
					if (Array.isArray(prepared)) return prepared
					const result = await prepared
					await verify(version)
					return result
				})
			}
			const prepared = options.prepareMessages!()
			if (!turn.resumed || Array.isArray(prepared)) return prepared
			return Promise.resolve(prepared).then(result => {
				try { checkTurn(turn) }
				catch (error) { onFailure?.(); throw error }
				return result
			})
		},
	}
}

// 两个输入框共用。异步回包只能填写发起核对时的输入框，不覆盖后来输入的文字。
export function trackRadioResume(draft: Ref<string>, resumed: Ref<string | undefined>, error: Ref<string>) {
	const verified = ref<string>()
	watch(resumed, (value, _old, onCleanup) => {
		verified.value = undefined
		if (!value) return
		const request = radioResumeRequest(value)
		if (!request) return
		let cancelled = false
		const stopDraft = request.fill ? watch(draft, () => { resumed.value = undefined }, {flush: "sync"}) : undefined
		onCleanup(() => { cancelled = true; stopDraft?.() })
		void checkedRadioNote(request.version).then(note => {
			if (cancelled || value !== resumed.value) return
			stopDraft?.()
			if (!note) {
				if (request.fill) resumed.value = undefined
				error.value = missingRadioChapter
				return
			}
			verified.value = request.version
			if (error.value === missingRadioChapter) error.value = ""
			if (request.fill) draft.value = note
		})
	}, {flush: "sync"})
	return verified
}

export function useChatControls(draft: Ref<string>, side: "main" | "float", stop: () => void, nod: () => void) {
	const once = ref<ReplyMode>()
	const session = ref<ReplyMode>("natural")
	const silent = ref(readSilence())
	const quote = ref<ChatQuote>()
	const resumed = ref<string>()
	const error = ref("")
	const checkedRadio = trackRadioResume(draft, resumed, error)
	const saveFailure = ref("")
	const menu = ref<"style" | "draft" | "">("")
	const current = computed(() => silent.value ? "quiet" : once.value ?? session.value)
	const label = computed(() => silent.value ? "两窗回复与朗读已暂停" : styleNames[current.value])
	let previous: ReplyStyle | undefined
	const recoveryKey = "nori.chat.draft." + side + ".v1"
	const recovered = ref("")
	const persist = () => {
		try {
			// 接续原话仍由书签持有，不在删改后从普通草稿恢复旧版本。
			const pending = [recovered.value, resumed.value ? "" : draft.value].filter(Boolean)
			if (!pending.length) localStorage.removeItem(recoveryKey)
			else localStorage.setItem(recoveryKey, JSON.stringify({text: pending.join("\n\n"), expires: Date.now() + 86400000}))
		} catch { error.value = "草稿未保存，请复制后再离开。" }
	}
	const restore = (action: "restore" | "append" | "drop") => {
		if (action === "append") draft.value = [draft.value, recovered.value].filter(Boolean).join("\n\n")
		if (action === "restore") { resumed.value = undefined; draft.value = recovered.value }
		recovered.value = ""
		menu.value = ""
		persist()
	}
	const hold = (text: string) => {
		if (text) recovered.value = [recovered.value, text].filter(Boolean).join("\n\n")
		persist()
	}
	watch(draft, (value, old) => {
		if (old && !value) resumed.value = undefined
		saveFailure.value = ""
		persist()
	})
	const refresh = () => {
		const now = readSilence()
		if (now && !silent.value) stop()
		silent.value = now
	}
	const storage = (event: StorageEvent) => { if (!event.key || event.key === silenceKey) refresh() }
	onMounted(() => {
		try {
			const raw = localStorage.getItem(recoveryKey)
			if (raw) {
				const old = JSON.parse(raw)
				if (old.expires > Date.now() && typeof old.text === "string") recovered.value = old.text
				else localStorage.removeItem(recoveryKey)
			}
		} catch { error.value = "无法读取旧草稿。" }
		window.addEventListener("storage", storage)
		window.addEventListener("nori-app-resume", refresh)
	})
	onBeforeUnmount(() => {
		window.removeEventListener("storage", storage)
		window.removeEventListener("nori-app-resume", refresh)
	})
	const setSilent = (on: boolean) => {
		try { localStorage.setItem(silenceKey, on ? "1" : "0") }
		catch { error.value = "未能更新全局安静，请检查存储。"; return false }
		refresh()
		menu.value = ""
		if (on) nod()
		return true
	}
	const choose = (mode: ReplyMode, scope: "once" | "session") => {
		once.value = scope === "once" ? mode : undefined
		if (scope === "session") session.value = mode
		menu.value = ""
		if (mode === "quiet") {
			stop()
			nod()
		}
	}
	const localCommand = (text: string) => {
		const value = silenceCommand(text)
		if (value === undefined) return false
		if (setSilent(value)) draft.value = ""
		return true
	}
	const capture = (text = "", includeSources = true): TurnControls => ({
		style: replyStyle(current.value, text, previous),
		quote: includeSources && quote.value ? {...quote.value} : undefined,
		resumed: includeSources ? checkedRadio.value ?? resumed.value : undefined,
		checkedRadio: includeSources ? checkedRadio.value : undefined,
	})
	const consume = (turn: TurnControls, includeSources = true) => {
		if (turn.style.text) previous = turn.style
		once.value = undefined
		if (includeSources) { quote.value = undefined; resumed.value = undefined }
	}
	const localOnly = (turn: TurnControls) => {
		refresh()
		if (turn.style.text && !silent.value && current.value !== "quiet") return false
		stop()
		nod()
		if (!silent.value) consume(turn, false)
		return true
	}
	const copy = async (text: string) => {
		try { await navigator.clipboard.writeText(text) }
		catch { error.value = "暂时无法访问剪贴板，请长按文字手动复制。" }
	}
	return reactive({
		once, session, silent, label, current, quote, resumed, error, saveFailure, menu, recovered,
		restore, hold, persist, choose, setSilent, capture, consume, localOnly, localCommand, copy,
		ambient: () => !draft.value && !quote.value && !readSilence() && replyStyle(current.value).ambient,
	})
}
export type ChatControls = ReturnType<typeof useChatControls>

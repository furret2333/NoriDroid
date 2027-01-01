import {ref, type Ref} from "vue"
import {acceptChatMessage, createChatMessage, discardChatMessages, getChatPersistError, loadSettings, type ChatMsg} from "../services/chat"
import {createContinuationInput} from "../services/chat/continuation"
import {prepareChatMemoryWork} from "../services/chat/memoryWork"
import {ChangedContinuation, checkTurn, type ChatControls, type TurnControls} from "./useChatControls"

export type BubbleTurn = {message: ChatMsg; turn: TurnControls; blocked?: string}

export function useBubbleQueue(draft: Ref<string>, controls: ChatControls, busy: Readonly<Ref<boolean>>,
	run: (item: BubbleTurn) => Promise<void>, notify: (text: string) => void) {
	const pending = ref<BubbleTurn[]>([])
	let draining = false
	let closed = false
	const continuation = createContinuationInput()
	const useNote = (text: string, fromButton = false) => {
		const note = continuation(text, fromButton)
		if (!note) return false
		if (note.draft !== undefined) draft.value = note.draft
		controls.resumed = note.resumed
		notify(note.feedback)
		return true
	}
	const recallContinuation = () => {
		if (draft.value.trim() && !window.confirm("用接续留言替换当前输入？")) return
		useNote("接着上次", true)
	}
	const drain = async () => {
		if (draining || closed || busy.value) return
		draining = true
		try {
			while (pending.value.length && !closed && !busy.value) {
				const next = pending.value[0]
				if (next.blocked) break
				try {
					checkTurn(next.turn)
					if (controls.current === "quiet") throw new Error("当前已安静，排队暂停。")
					const cfg = loadSettings()
					if (!cfg.model.trim() || !cfg.apiKey.trim()) throw new Error("请先在主窗口完成模型配置。")
				} catch (error) {
					if (error instanceof ChangedContinuation && next.message.id && discardChatMessages([next.message.id], [])) {
						pending.value.shift()
						controls.error = error.message
						continue
					}
					next.blocked = (error as Error).message
					break
				}
				pending.value.shift()
				await run(next)
			}
		} finally { draining = false }
	}
	const cancel = (item: BubbleTurn) => {
		if (!item.message.id || !discardChatMessages([item.message.id], [])) {
			item.blocked = "撤回失败，已暂停排队。请检查存储并重试。"
			return false
		}
		pending.value = pending.value.filter(other => other.message.id !== item.message.id)
		if (draft.value || controls.quote) controls.hold(item.message.content)
		else {
			draft.value = item.message.content
			controls.quote = item.turn.quote
			controls.resumed = item.turn.resumed
		}
		return true
	}
	const send = async () => {
		const text = draft.value.trim()
		if (!text || controls.localCommand(text)) return
		// 关闭请求若被系统取消，用户重新明确提交即可继续使用当前页。
		closed = false
		if (!controls.quote && useNote(text)) return
		if (controls.resumed && /^(?:已经改完|已经完成|写完了|做完了)/.test(text)) controls.resumed = undefined
		const turn = controls.capture(text)
		if (controls.localOnly(turn)) return
		try { checkTurn(turn) }
		catch (error) { controls.error = (error as Error).message; return }
		const settings = loadSettings()
		if (!settings.apiKey.trim() || !settings.model.trim()) {
			controls.error = "请先在主 App 配置 API Key 和模型"
			return
		}
		const message = createChatMessage("user", text)
		if (!turn.quote) prepareChatMemoryWork(message, text, settings)
		if (!acceptChatMessage(message)) {
			controls.saveFailure = "消息尚未保存：" + (getChatPersistError() || "请检查存储权限后重试")
			return
		}
		controls.error = ""
		draft.value = ""
		controls.consume(turn)
		pending.value.push({message, turn})
		await drain()
	}
	const enter = (event: KeyboardEvent) => {
		if (event.isComposing || event.shiftKey || event.keyCode === 229) return
		event.preventDefault()
		void send()
	}
	const close = () => {
		if (pending.value.length && !window.confirm("关闭前撤回排队项并把文字留在草稿里？")) return false
		for (const item of [...pending.value]) if (!cancel(item)) return false
		controls.persist()
		closed = true
		return true
	}
	return {pending, drain, cancel, send, enter, close, recallContinuation}
}

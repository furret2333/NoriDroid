import {newUsageTask} from "../usage"
import {flushChatPersist, loadChat, sendChat, trimChatPrefix, type ChatMsg, type Settings} from "./index"
import {historyTrimPlan, summarizeIfNeeded} from "../memory"
import {readMemoryDispatchToken} from "../memory/storage"
import {bufferDiarySource} from "../nori-diary"

/** Commit against the same prefix that was available to the organizer. */
export const trimOrganizedChat = (messages: readonly ChatMsg[], enabled: () => boolean): boolean => {
	if (!enabled()) return false
	const {drop, trimmed} = historyTrimPlan(messages.length)
	return drop > 0 && trimChatPrefix(messages.slice(0, drop), trimmed,
		prefix => enabled() && bufferDiarySource(prefix))
}

type OrganizeSettings = Readonly<Pick<Settings, "apiKey" | "baseUrl" | "model" | "memoryLlmExtract" | "trimHistory">>
let organizing = false
/** A saved submission can reach the history organizer even when its reply never completed. */
export const organizeChatHistory = async (readSettings: () => OrganizeSettings, idle: () => boolean): Promise<boolean> => {
	if (organizing) return false
	const {apiKey, model, memoryLlmExtract} = readSettings()
	if (!apiKey.trim() || !model.trim() || !flushChatPersist()) return false
	organizing = true
	try {
		const messages = loadChat(false)
		const task = newUsageTask()
		const organized = await summarizeIfNeeded(messages, async (prompt, available) => {
			if (available?.() === false) return ""
			const live = readSettings()
			if (live.memoryLlmExtract !== memoryLlmExtract) return ""
			const payload: ChatMsg[] = [{role: "system", content: prompt, ts: Date.now()}]
			let memoryToken: string | undefined
			const reply = await sendChat(live.baseUrl, live.apiKey, live.model, payload, false, {
				usage: {kind: "memory", task, automatic: true},
				prepareMessages: () => {
					memoryToken = readMemoryDispatchToken()
					if (available?.() === false || readSettings().memoryLlmExtract !== memoryLlmExtract) {
						throw new Error("整理来源或设置已变化")
					}
					return payload
				},
				memoryDispatchToken: () => memoryToken,
			})
			return reply.ok ? (reply.content ?? "") : ""
		}, memoryLlmExtract, false, undefined, () => loadChat(false))
		return organized && trimOrganizedChat(messages, () => idle() && readSettings().trimHistory !== false)
	} finally { organizing = false }
}

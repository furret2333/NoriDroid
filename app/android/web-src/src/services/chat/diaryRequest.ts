import {newUsageTask} from "../usage"
import {sendChat, type ChatMsg, type Settings} from "./index"
import {readMemoryDispatchToken} from "../memory/storage"
import type {DiaryLlm} from "../nori-diary"

type Connection = Readonly<Pick<Settings, "baseUrl" | "apiKey" | "model">>

const messages = (system: string, material = ""): ChatMsg[] => [
	{role: "system", content: system, ts: Date.now()},
	{role: "user", content: material, ts: Date.now()},
]

/** Bind the final diary material to the memory snapshot that preceded its deletion checks. */
export const diaryRequest = (settings: () => Connection, signal: AbortSignal, automatic = false): DiaryLlm => {
	const task = newUsageTask()
	return async (system, material, prepare) => {
		const {baseUrl, apiKey, model} = settings()
		let token: string | undefined
		const reply = await sendChat(baseUrl, apiKey, model, messages(system, material), false, {
			usage: {kind: "diary", task, automatic}, signal,
			prepareMessages: () => {
				// Legacy bridges have no token. They still recheck material when the queue drains.
				token = readMemoryDispatchToken()
				const fresh = prepare?.() ?? {system, material}
				return messages(fresh.system, fresh.material)
			},
			memoryDispatchToken: () => token,
		})
		if (!reply.ok) throw new Error(reply.message || "日记生成失败，请稍后重试")
		return reply.content ?? ""
	}
}

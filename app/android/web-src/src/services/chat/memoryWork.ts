import {newUsageTask} from "../usage"
import {createChatMessage, loadChat, sendChat, updateChatMemoryWork, type ChatMsg, type Settings} from "./index"
import {sameMessageSource, type ChatMemoryPurpose} from "./history"
import {currentMemoryGeneration, extractMemoriesSmart, flushMemoryPersist, memoryWorkInputs, pruneDoneGoals} from "../memory"
import {goalStatements} from "../memory/goals"
import {readMemoryDispatchToken} from "../memory/storage"

type MemorySettings = Readonly<Pick<Settings, "memoryRealtimeExtract" | "memoryLlmExtract" | "apiKey" | "model" | "baseUrl">>

export const prepareChatMemoryWork = (source: ChatMsg, text: string, settings: MemorySettings): void => {
	const pending: ChatMemoryPurpose[] = []
	if (!text) return
	if (settings.memoryRealtimeExtract) pending.push("extract")
	if (settings.memoryLlmExtract && goalStatements(text).length) pending.push("goal")
	if (pending.length) source.memoryWork = {generation: currentMemoryGeneration(), pending}
}

type ReadSettings = () => MemorySettings
type OnResult = (source: ChatMsg, purpose: ChatMemoryPurpose, results: string[]) => void
let active: Promise<void> | null = null
let rerun = false
let retryTimer: ReturnType<typeof setTimeout> | undefined

/** Run the work recorded with an accepted message. The reply has its own lifecycle. */
export const resumeChatMemoryWork = (readSettings: ReadSettings, onResult: OnResult): Promise<void> => {
	if (active) { rerun = true; return active }
	clearTimeout(retryTimer)
	active = (async () => {
		do {
			rerun = false
			try { await processChatMemoryWork(readSettings, onResult) }
			catch (error) { console.error("[mem] 已提交消息的记忆任务暂未完成", error) }
		} while (rerun)
	})().finally(() => { active = null })
	return active
}

// Only context may be projected. The source must remain the original evidence, including its offsets.
const readInputs = (source: ChatMsg, token: string, generation: string) => {
	const messages = loadChat(false)
	const index = messages.findIndex(message => sameMessageSource(message, source))
	const work = messages[index]?.memoryWork
	if (work?.lease?.token !== token || work.lease.expires <= Date.now()) return
	const history = messages.slice(Math.max(0, index - 6), index).filter(m => m.role !== "system")
	const safe = memoryWorkInputs(source, history, generation)
	return safe && {pending: work.pending, ...safe}
}

const processChatMemoryWork = async (readSettings: ReadSettings, onResult: OnResult): Promise<void> => {
	let retryAt = Infinity

	for (const source of loadChat(false)) {
		if (!source.memoryWork?.pending?.length || source.role !== "user" || source.origin === "touch") continue
		const expires = source.memoryWork.lease?.expires ?? 0
		if (expires > Date.now()) { retryAt = Math.min(retryAt, expires); continue }
		const generation = currentMemoryGeneration()
		if (generation === null) break
		// A source accepted while the library was unreadable is still durable. A later clear supersedes it.
		const acceptedGeneration = source.memoryWork.generation
		const sameGeneration = acceptedGeneration === null
			? source.ts > Number(generation.split(":", 1)[0]) : acceptedGeneration === generation
		const lease = {token: createChatMessage("system", "").id!, expires: Date.now() + 210_000}
		const acquired = updateChatMemoryWork(source, work =>
			work.pending.length && (!work.lease || work.lease.expires <= Date.now()) ? {...work, lease} : undefined)
		if (!acquired) continue
		const text = source.content.replace(/^\[图片\] /, "")
		const inputs = () => readInputs(source, lease.token, generation)
		try {
			for (const purpose of source.memoryWork.pending) {
				const input = inputs()
				if (!input?.pending.includes(purpose)) continue
				const settings = readSettings()
				const enabled = purpose === "extract" ? settings.memoryRealtimeExtract : settings.memoryLlmExtract
				const canCall = settings.memoryLlmExtract && settings.apiKey.trim() && settings.model.trim()
				let results: string[] = []
				const task = newUsageTask()
				if (sameGeneration && enabled && input.eligible) {
					if (purpose === "goal" && !canCall) continue
					const {recent} = input
					const sourceAvailable = (): boolean => {
						const now = inputs()
						return !!now?.eligible && now.pending.includes(purpose) && now.recent.length === recent.length &&
							recent.every((message, i) => sameMessageSource(message, now.recent[i]))
					}
					let failed = false
					const call = async (prompt: string, candidatesAvailable?: () => boolean): Promise<string> => {
						try {
							const live = readSettings()
							const payload: ChatMsg[] = [{role: "system", content: prompt, ts: Date.now()}]
							let memoryToken: string | undefined
							const reply = await sendChat(live.baseUrl, live.apiKey, live.model, payload, false, {
								usage: {kind: "memory", task, automatic: true},
								prepareMessages: () => {
									memoryToken = readMemoryDispatchToken()
									const current = readSettings()
									if (!sourceAvailable() || candidatesAvailable?.() === false ||
										!current.memoryLlmExtract || (purpose === "extract" && !current.memoryRealtimeExtract)) {
										throw new Error("记忆来源或设置已变化")
									}
									return payload
								},
								memoryDispatchToken: () => memoryToken,
							})
							if (!reply.ok || !reply.content?.trim()) throw new Error(reply.message || "记忆请求未完成")
							return reply.content
						} catch (error) { failed = true; throw error }
					}
					try {
						results = purpose === "extract" ?
							(await extractMemoriesSmart(text, canCall ? call : null, recent, source, sourceAvailable)).tips :
							await pruneDoneGoals(text, call, recent, source, sourceAvailable)
					} catch { continue }
					if (failed || !sourceAvailable() || !await flushMemoryPersist()) continue
				}
				if (updateChatMemoryWork(source, work => work.lease?.token === lease.token ?
					{...work, pending: work.pending.filter(job => job !== purpose)} : undefined) && results.length) {
					onResult(source, purpose, results)
				}
			}
		} finally {
			updateChatMemoryWork(source, work => work.lease?.token === lease.token ? {...work, lease: undefined} : undefined)
		}
	}
	if (Number.isFinite(retryAt)) {
		clearTimeout(retryTimer)
		retryTimer = setTimeout(() => { void resumeChatMemoryWork(readSettings, onResult) }, Math.max(0, retryAt - Date.now()))
	}
}

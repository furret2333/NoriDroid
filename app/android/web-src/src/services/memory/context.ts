import {loadChat, type ChatMsg, type ChatRequestOptions} from "../chat"
import {commitRecall, selectGoalCare, commitGoalCare, historicalFactKey, materializeRecall, recentTopicsBlock,
	selectRecall, selectRecallSmart, summaryContext, memoryHistoryForAi, chatProfileBlock, type MemoryRecall} from "./index"
import {recordRecall, type RecallMetrics} from "./diag"
import type {RecallTurn} from "./query"
import {readMemoryDispatchToken, readMemoryProfileDispatchToken} from "./storage"

/** 主界面与悬浮窗共用：迟到候选只读，结束竞速时撤销定时器及辅助调用。 */
export const selectRecallWithinBudget = async (
	query: string,
	llmCall: ((prompt: string, signal: AbortSignal, memoryToken?: string) => Promise<string>) | null,
	budgetMs: number,
	signal?: AbortSignal,
	recent: readonly RecallTurn[] = [],
): Promise<MemoryRecall> => {
	let memoryToken: string | undefined
	if (llmCall) {
		try { memoryToken = readMemoryDispatchToken() } catch { llmCall = null }
	}
	recent = memoryHistoryForAi(recent)
	const start = performance.now()
	let candidateMetrics: Pick<RecallMetrics, "candidates" | "channels" | "contextTurns"> | undefined
	const finish = (selection: MemoryRecall): MemoryRecall => {
		if (selection.metrics) {
			selection = {...selection, metrics: {...selection.metrics, elapsedMs: performance.now() - start}}
			recordRecall(selection.metrics!)
		}
		return selection
	}
	const fallback = (outcome?: RecallMetrics["outcome"]): MemoryRecall => {
		const selection = selectRecall(query, recent)
		return outcome ? {...selection, source: "smart-fallback", note: `AI 召回降级：${outcome}`,
			metrics: {...selection.metrics!, ...candidateMetrics, outcome}} : selection
	}
	if (signal?.aborted) return finish(fallback("cancelled"))
	if (!llmCall) return finish(fallback())
	const abort = new AbortController()
	let cancel: (selection: MemoryRecall) => void = () => {}
	const onAbort = (): void => { cancel(fallback("cancelled")); abort.abort() }
	signal?.addEventListener("abort", onAbort, {once: true})
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const fast = new Promise<MemoryRecall>(resolve => {
			cancel = resolve
			timer = setTimeout(() => resolve(fallback("budget-timeout")), Math.max(0, budgetMs))
		})
		const smart = selectRecallSmart(query, prompt => llmCall(prompt, abort.signal, memoryToken), 6, recent,
			data => {candidateMetrics = data}).catch(() => fallback("network-error"))
		return finish(await Promise.race([smart, fast]))
	} finally {
		if (timer) clearTimeout(timer)
		abort.abort()
		signal?.removeEventListener("abort", onAbort)
	}
}

/** 队列真正发送时刷新记忆及摘要，预算淘汰掉的块不计数。 */
export const memoryChatOptions = (selection: MemoryRecall, payload: ChatMsg[], timeAware: boolean, reference?: () => string,
	allowProfile = false): ChatRequestOptions => {
	const requestId = `memory-${Date.now()}-${Math.random().toString(36).slice(2)}`
	let sent: ReturnType<typeof materializeRecall>
	let exactMessage: ChatMsg | undefined
	let recallMessage: ChatMsg | undefined
	let profileMessage: ChatMsg | undefined
	let firstAuxiliaryMessage: ChatMsg | undefined
	let memoryToken: string | undefined
	let profileToken: string | undefined
	let goal: ReturnType<typeof selectGoalCare> = null
	return {
		timeAware,
		inputCharBudget: 16000,
		prioritySystemMessage: message => message === exactMessage,
		optionalSystemMessage: message => message === profileMessage,
		auxiliarySystemMessage: message => message === firstAuxiliaryMessage,
		memoryDispatchToken: actual => profileMessage && actual.includes(profileMessage) ? profileToken : memoryToken,
		prepareMessages: (): ChatMsg[] => {
			memoryToken = readMemoryDispatchToken()
			const historical = !!historicalFactKey(selection.query)
			profileToken = undefined
			const safePayload = memoryHistoryForAi(payload)
			const latestUser = [...payload].reverse().find(message => message.role === "user")
			if (latestUser && !safePayload.includes(latestUser)) throw new Error("当前消息涉及已删除的素材，请重新确认后再发送")
			sent = materializeRecall(selection)
			goal = selectGoalCare()
			const first = safePayload.findIndex(m => m.role !== "system")
			const split = first < 0 ? safePayload.length : first
			const system = (content?: string): ChatMsg | undefined => content ? {role: "system", content, ts: 0} : undefined
			exactMessage = system(sent.exactText ?? (sent.ambiguous
				? "【记忆待确认】这个个人资料字段有相互冲突的记录。请向用户确认，不要从其他上下文猜测。"
				: undefined))
			recallMessage = system(exactMessage ? sent.otherText : sent.text)
			const summary = summaryContext(timeAware, historical)
			const extras = [system(reference?.()), system(summary.text),
				system(recentTopicsBlock()), system(goal?.prompt), recallMessage, exactMessage].filter(message => message !== undefined)
			profileMessage = undefined
			if (memoryToken && allowProfile && !historical && latestUser) {
				try {
					profileToken = readMemoryProfileDispatchToken()
					if (profileToken === `profile:${memoryToken}`) {
						const coveredSources = [...(sent.sourceIds ?? []),
							...summary.summaries.flatMap(item => item.evidence?.ids ?? []),
							...safePayload.flatMap(message => message.id ? [message.id] : [])]
						const coveredText = [...extras, ...safePayload].flatMap(message => message.parts?.length
							? message.parts.flatMap(part => part.type === "text" ? [part.text] : [])
							: [message.content])
						profileMessage = system(chatProfileBlock(latestUser.content, loadChat(false), sent.ids,
							coveredText, coveredSources))
					}
				} catch { profileMessage = undefined }
				if (profileMessage) extras.push(profileMessage)
			}
			firstAuxiliaryMessage = extras[0]
			return [...safePayload.slice(0, split), ...extras, ...safePayload.slice(split)]
		},
		onDispatched: (actual: ChatMsg[]): void => {
			if (goal && actual.some(m => m.role === "system" && m.content === goal!.prompt)) commitGoalCare(goal)
			const ids = sent.ids.filter(id => {
				const message = exactMessage && id === selection.exactId ? exactMessage : recallMessage
				return message && actual.includes(message)
			})
			commitRecall(selection, requestId, ids)
		},
	}
}

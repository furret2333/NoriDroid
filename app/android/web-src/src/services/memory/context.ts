import {loadChat, type ChatMsg, type ChatRequestOptions} from "../chat"
import {sameMessageSource} from "../chat/history"
import {commitGoalCare, reinforceRecall, recordRecallExposure, selectGoalCare, historicalFactKey, prepareChatMemory,
	selectRecall, selectRecallSmart, contextHistory, chatProfileBlock, type MemoryRecall} from "./index"
import {recordRecall, type RecallMetrics} from "./diag"
import type {RecallTurn} from "./query"
import {readMemoryDispatchToken, readMemoryProfileDispatchToken} from "./storage"
import {allowAmbientAfterChat, asksAboutGoal} from "./goals"
import {goalPaused, quietState} from "../chat/quiet"

// Both chat entry points commit a submit before dispatch. Read the shared journal without replacing the visible list.
const reminderHistory = (): ChatMsg[] | null => {
	try { return loadChat(false) } catch { return null }
}

export const allowAmbientFromChat = (): boolean => {
	const journal = reminderHistory()
	return !!journal && allowAmbientAfterChat(journal)
}

export const ambientGoalFromChat = () => {
	const journal = reminderHistory()
	if (!journal) return null
	const state = quietState(journal)
	return allowAmbientAfterChat(journal, state) ? selectGoalCare("", state) : null
}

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
export interface GoalCareReceipt {question: string; confirm: () => void}

export const memoryChatOptions = (selection: MemoryRecall, payload: ChatMsg[], timeAware: boolean, reference?: () => string,
	allowProfile = false, onGoalAccepted?: (receipt: GoalCareReceipt) => void,
	onRecallAccepted?: (ids: readonly string[]) => void, allowQuestion = true): ChatRequestOptions => {
	const issuedAt = Date.now()
	const requestId = `memory-${issuedAt}-${Math.random().toString(36).slice(2)}`
	let sent: ReturnType<typeof prepareChatMemory>["recall"]
	let exactMessage: ChatMsg | undefined
	let recallMessage: ChatMsg | undefined
	let profileMessage: ChatMsg | undefined
	let firstAuxiliaryMessage: ChatMsg | undefined
	let memoryToken: string | undefined
	let profileToken: string | undefined
	let goalMessage: ChatMsg | undefined
	let goal: ReturnType<typeof selectGoalCare>
	let acceptedIds: string[] | undefined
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
			const latestUser = [...payload].reverse().find(message => message.role === "user")
			const journal = reminderHistory()
			const history = journal?.length ? journal : payload
			const state = quietState(history)
			const reminderAllowed = journal && allowAmbientAfterChat(history, state)
			const current = [...history].reverse().find(m => m.role === "user" && m.origin !== "touch")
			const direct = journal && latestUser && (current === latestUser || current?.id && current.id === latestUser.id)
			const allowed = {...selection, ranked: selection.ranked.filter(({item}) =>
				!item.tags?.includes("goal") || (reminderAllowed && !goalPaused(state, item.content)) ||
				(direct && asksAboutGoal(latestUser.content, item)))}
			const recent = journal ? contextHistory(journal) : []
			const byId = new Map(recent.map(m => [m.id, m]))
			// A different window may have edited an earlier turn. Use it for local checks only.
			const pending = payload.filter(m => {
				const saved = m.id && byId.get(m.id)
				if (m === latestUser || m.role !== "user" || !saved || sameMessageSource(m, saved)) return true
				// A multipart request can carry the journal text in its text part instead of the placeholder.
				const text = m.parts?.find(part => part.type === "text")
				return !!text && sameMessageSource({...m, content: text.text}, saved)
			})
			const {history: safePayload, recall, summary, topics} = prepareChatMemory(allowed, pending,
				recent, latestUser, timeAware, historical)
			sent = recall
			const first = safePayload.findIndex(m => m.role !== "system")
			const split = first < 0 ? safePayload.length : first
			const system = (content?: string): ChatMsg | undefined => content ? {role: "system", content, ts: 0} : undefined
			exactMessage = system(sent.exactText ?? (sent.ambiguous
				? "【记忆待确认】这个个人资料字段有相互冲突的记录。请向用户确认，不要从其他上下文猜测。"
				: undefined))
			recallMessage = system(exactMessage ? sent.otherText : sent.text)
			goal = !allowQuestion || !reminderAllowed || latestUser?.origin === "touch" ? null : selectGoalCare(latestUser?.content ?? selection.query, state)
			goalMessage = system(goal?.prompt)
			const extras = [system(reference?.()), system(summary.text),
				system(topics), goalMessage, recallMessage, exactMessage].filter(message => message !== undefined)
			profileMessage = undefined
			if (journal && memoryToken && allowProfile && !historical && latestUser) {
				try {
					profileToken = readMemoryProfileDispatchToken()
					if (profileToken === `profile:${memoryToken}`) {
						const coveredSources = [...(sent.sourceIds ?? []),
							...summary.summaries.flatMap(item => item.evidence?.ids ?? []),
							...safePayload.flatMap(message => message.id ? [message.id] : [])]
						const coveredText = [...extras, ...safePayload].flatMap(message => message.parts?.length
							? message.parts.flatMap(part => part.type === "text" ? [part.text] : [])
							: [message.content])
						profileMessage = system(chatProfileBlock(latestUser.content, journal, sent.ids,
							coveredText, coveredSources))
					}
				} catch { profileMessage = undefined }
				if (profileMessage) extras.push(profileMessage)
			}
			firstAuxiliaryMessage = extras[0]
			return [...safePayload.slice(0, split), ...extras, ...safePayload.slice(split)]
		},
		onAccepted: (actual: ChatMsg[]): void => {
			if (acceptedIds) return
			acceptedIds = sent.ids.filter(id => {
				const message = exactMessage && id === selection.exactId ? exactMessage : recallMessage
				return message && actual.includes(message)
			})
			const goalIncluded = !!goalMessage && actual.includes(goalMessage)
			onRecallAccepted?.(acceptedIds)
			recordRecallExposure(selection, acceptedIds, goalIncluded)
			const acceptedGoal = goal
			if (goalIncluded && acceptedGoal?.question) {
				onGoalAccepted?.({question: acceptedGoal.question, confirm: () => { commitGoalCare(acceptedGoal) }})
			}
		},
		onReplyCompleted: (content): void => {
			if (acceptedIds && content.trim()) reinforceRecall(selection, requestId, acceptedIds, issuedAt)
		},
	}
}

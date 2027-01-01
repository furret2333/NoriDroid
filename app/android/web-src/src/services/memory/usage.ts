import {memoryContentKeys, type MemoryContentAction, type MemoryStoreData} from "./core"
import {deletedAction, summaryFactKeys, textMentionsMemory} from "./lifecycle"
import {independentFactSpans, textFingerprint} from "./evidence"
import {factSentences} from "./factText"

export interface MemoryUsageMessage {
	id?: string
	ts?: number
	role: string
	content: string
	parts?: readonly ({type: string; text?: string} | {type: string; image_url: unknown})[]
}

const mentionsAction = (text: string, action: MemoryContentAction): boolean => {
	const sentences = factSentences(text).map(sentence =>
		sentence.trim().replace(/^(?:请)?(?:记住|记着|别忘了|帮我记下|记一下)[：:，,\s]*/, ""))
	const keys = new Set(sentences.flatMap(summaryFactKeys))
	return (action.summaryKeys ?? []).some(key => keys.has(key)) ||
		sentences.some(sentence => memoryContentKeys(sentence).includes(action.key))
}

const retainIndependentFacts = <T extends MemoryUsageMessage>(message: T, excluded: readonly MemoryContentAction[]): T[] => {
	// A part or a changed/legacy source cannot prove these offsets still describe the whole payload.
	if (message.role !== "user" || message.parts?.length || !message.id || !Number.isFinite(message.ts)) return []
	const spans = independentFactSpans(message.content)
	if (!spans.length) return []
	const version = textFingerprint(message.content)
	const removed = new Set<number>()
	for (const action of excluded) {
		const source = action.sourceMessages?.find(source => source.id === message.id)
		if (!source || source.ts !== message.ts || source.textVersion !== version || !Array.isArray(source.ranges) || !source.ranges.length) return []
		for (const range of source.ranges) {
			if (!range) return []
			const span = spans.find(span => span.start === range.start && span.end === range.end)
			if (!span || !mentionsAction(span.text, action)) return []
			removed.add(span.start)
		}
	}
	const kept = spans.filter(span => !removed.has(span.start) && !excluded.some(action => mentionsAction(span.text, action)))
	return kept.length ? [{...message, content: kept.map(span => `${span.text}。`).join("")}] : []
}

/** Chat may project verified source ranges. Other consumers keep the whole-message safety rule. */
export const filterMemoryMessages = <T extends MemoryUsageMessage>(store: MemoryStoreData, messages: readonly T[], projectRanges = false): T[] => {
	const actions = store.contentActions ?? []
	const exclusions = actions.filter(deletedAction)
	const superseded = store.memories.filter(item => item.invalidAt && item.supersededBy)
	if (!exclusions.length && !superseded.length) return [...messages]
	return messages.flatMap(message => {
		if (message.role === "system") return [message] // User-authored persona is independent of chat history.
		const texts = [message.content, ...(message.parts ?? []).flatMap(part =>
			part.type === "text" && "text" in part && typeof part.text === "string" ? [part.text] : [])]
		if (superseded.some(item => item.sourceMessages?.some(source => source.id === message.id) ||
			((!Number.isFinite(message.ts) || message.ts! <= item.invalidAt!) && texts.some(text => textMentionsMemory(text, item))))) return []
		const blocked = exclusions.filter(action => {
			// Old source identity stays excluded even after another same-text authorization.
			if (message.id && action.sourceMessages?.some(source => source.id === message.id)) return true
			if (!texts.some(text => mentionsAction(text, action))) return false
			const authorized = message.id && actions.some(other =>
				(other.state === "authorized" || other.state === "restored") &&
				(other.key === action.key || (other.summaryKeys ?? []).some(key => action.summaryKeys?.includes(key))) &&
				other.sourceMessages?.some(source => source.id === message.id) &&
				texts.some(text => mentionsAction(text, other)))
			if (authorized) return false
			// Legacy copies without a reliable time cannot prove that they are a new statement.
			return !Number.isFinite(message.ts) || message.ts! <= action.at
		})
		if (!blocked.length) return [message]
		return projectRanges ? retainIndependentFacts(message, blocked) : []
	})
}

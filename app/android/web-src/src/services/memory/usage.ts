import {memoryContentKey, type MemoryContentAction, type MemoryStoreData} from "./core"
import {deletedAction, summaryFactKeys, textMentionsMemory} from "./lifecycle"

export interface MemoryUsageMessage {
	id?: string
	ts?: number
	role: string
	content: string
	parts?: readonly ({type: string; text?: string} | {type: string; image_url: unknown})[]
}

const mentionsAction = (text: string, action: MemoryContentAction): boolean => {
	const sentences = (text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) ?? []).map(sentence =>
		sentence.trim().replace(/^(?:请)?(?:记住|记着|别忘了|帮我记下|记一下)[：:，,\s]*/, ""))
	const keys = new Set(sentences.flatMap(summaryFactKeys))
	return (action.summaryKeys ?? []).some(key => keys.has(key)) ||
		sentences.some(sentence => memoryContentKey(sentence) === action.key)
}

/** Only the AI copy is excluded. An inseparable affected message is omitted whole;
 * untouched messages retain their original objects, parts and exact formatting. */
export const filterMemoryMessages = <T extends MemoryUsageMessage>(store: MemoryStoreData, messages: readonly T[]): T[] => {
	const actions = store.contentActions ?? []
	const exclusions = actions.filter(deletedAction)
	const superseded = store.memories.filter(item => item.invalidAt && item.supersededBy)
	if (!exclusions.length && !superseded.length) return [...messages]
	return messages.filter(message => {
		if (message.role === "system") return true // User-authored persona is independent of chat history.
		const texts = [message.content, ...(message.parts ?? []).flatMap(part =>
			part.type === "text" && "text" in part && typeof part.text === "string" ? [part.text] : [])]
		if (superseded.some(item => item.sourceMessages?.some(source => source.id === message.id) ||
			((!Number.isFinite(message.ts) || message.ts! <= item.invalidAt!) && texts.some(text => textMentionsMemory(text, item))))) return false
		return !exclusions.some(action => {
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
	})
}

import {isActiveMemory, normalizeForCompare, selfFact, type MemoryItem} from "./core"
import {factualClauses, type EvidenceMessage} from "./evidence"
import {textMentionsMemory} from "./lifecycle"
import {selfQueryFactKey} from "./subjects"

export type ProfileScope = "address" | "background" | "communication" | "preference" | "goal" | "experience"

type ProfileEntry<Message extends EvidenceMessage> = {
	memory: MemoryItem
	source: Message | null
	scope: ProfileScope
}

const preferenceStatement = /^(我)?(不喜欢|喜欢|讨厌|反感|最喜欢|最爱)\s*(\S.*)$/
const communicationStyle = /^(?:我)?喜欢(?:你)?(?:简洁|简短|直接|详细|委婉|口语化|分点)(?:地)?(?:的)?(?:回答|回复|说明|解释)$/
const sharedExperience = /^(?:去年|上次|昨天|之前|曾经|那次)?(?:我和(?:你|Nori|诺里)|我们一起|咱俩)(?:一起)?(?:完成了|做完了|解决了|参加了|试过|去过|聊过|看过|做了|玩过|排查了).+/iu
const factStatement = (text: string, historical = false): string | null => {
	const statement = text.trim().replace(/[。！!]+$/, "")
	if (/[，,。！？!?；;\n“”「」『』"'‘’：:]/.test(statement)) return null
	return factualClauses(statement, historical)[0] === statement ? statement : null
}

const preferenceKey = (text: string, requireSelf: boolean): string | undefined => {
	const statement = factStatement(text)
	if (!statement || /只是|只在|仅在|最近|这次|今天|暂时|一时|让我说/.test(statement)) return
	const match = preferenceStatement.exec(statement)
	if (!match || (requireSelf && !match[1])) return
	return `${match[2]}${match[3]}`
}

const personalFact = (text: string) => {
	const statement = factStatement(text)
	const fact = statement && selfFact(statement)
	return fact && !/什么|啥|怎么|哪里|哪儿|哪天/.test(fact.value) ? fact : null
}

const classify = (memory: MemoryItem): {scope: ProfileScope; key: string; fromSource: (text: string) => boolean} | null => {
	if (memory.type === "preference") {
		const key = preferenceKey(memory.content, false)
		if (key) return {scope: communicationStyle.test(factStatement(memory.content)!) ? "communication" : "preference",
			key, fromSource: text => preferenceKey(text, true) === key}
	}
	if (memory.type === "core" || memory.type === "fact") {
		const fact = personalFact(memory.content)
		if (fact) return {scope: fact.key === "self:name" ? "address" : "background", key: fact.key, fromSource: text => {
			const source = personalFact(text)
			return source?.key === fact.key && source.value === fact.value
		}}
	}
	if (memory.type === "event") {
		const statement = factStatement(memory.content, true)
		if (statement && sharedExperience.test(statement)) {
			const key = normalizeForCompare(statement)
			return {scope: "experience", key, fromSource: text => {
				const source = factStatement(text, true)
				return !!source && /我和(?:你|Nori|诺里)|咱俩/iu.test(source) && normalizeForCompare(source) === key
			}}
		}
	}
	return null
}

export const deriveProfile = <Message extends EvidenceMessage>(
	memories: readonly MemoryItem[], messages: readonly Message[],
): ProfileEntry<Message>[] => {
	const active = memories.filter(memory => isActiveMemory(memory) && !memory.deletedAt && !memory.goalOutcome)
	const users = new Map(messages.filter(message => message.id && message.role === "user" && message.origin !== "touch")
		.map(message => [message.id, message]))
	const singleValues = new Map<string, string>()
	const conflicts = new Set<string>()
	for (const memory of active) {
		const fact = personalFact(memory.content)
		if (!fact) continue
		const previous = singleValues.get(fact.key)
		if (previous !== undefined && previous !== fact.value) conflicts.add(fact.key)
		singleValues.set(fact.key, fact.value)
	}
	const entries: ProfileEntry<Message>[] = []
	const shown = new Set<string>()
	for (const memory of active) {
		if (memory.tags?.includes("goal")) {
			if (memory.type === "project") entries.push({memory, source: null, scope: "goal"})
			continue
		}
		const fact = classify(memory)
		if (!fact || conflicts.has(fact.key) || shown.has(fact.key)) continue
		const record = (source: Message | null): void => {
			entries.push({memory, source, scope: fact.scope})
			shown.add(fact.key)
		}
		if (memory.sourceKind === "manual") record(null)
		else if (memory.sourceKind === "rule" || memory.sourceKind === "llm") for (const evidence of memory.sourceMessages ?? []) {
			const source = users.get(evidence.id)
			if (!source || (evidence.ts !== undefined && evidence.ts !== source.ts) || !fact.fromSource(source.content)) continue
			record(source)
			break
		}
	}
	return entries
}

const currentStyleRequest = /^(?:(?:请|你|麻烦|这次|这回|本轮|现在|先|就|可以|能(?:不能)?)\s*)*(?:只(?:要|给|说)|直接(?:给|贴)|别解释|不要(?:解释|展开)|(?:用)?一句话|简(?:单|短|洁)|详细|具体|分点|用.{1,12}(?:回答|回复|说明|解释))/
const currentAddressRequest = /(?:叫我|称呼我|别叫|不要叫|别称呼|不要称呼)|(?:我(?:现在|以后|改名后)?叫|我的(?:名字|称呼)(?:叫|是))/
const profileQuestion = /^(?:你(?:怎么看我|对我有什么印象|记得我哪些偏好|还记得我什么)|Nori记得我什么)[？?。！!]*$/iu

export const buildChatProfileBlock = (entries: readonly ProfileEntry<EvidenceMessage>[], query: string,
	coveredIds: ReadonlySet<string>, coveredText: readonly string[], coveredSources: ReadonlySet<string>): string => {
	if (query.split(/[，,。！？!?；;\n]/).some(clause => {
		const statement = clause.trim()
		return currentStyleRequest.test(statement) || communicationStyle.test(statement.replace(/^我不喜欢/, "我喜欢"))
	})) return ""
	const asked = profileQuestion.test(query.trim())
	const useAddress = !asked && !selfQueryFactKey(query) && !currentAddressRequest.test(query)
	const header = asked ? "【聊天画像】只介绍能核对的记忆和适用范围，避免推断性格。" :
		"【聊天画像】称呼仅在自然需要时用；表达方式以本轮要求为准。无需主动复述这些资料。"
	const ordered = [...entries].sort((left, right) =>
		(right.memory.sourceTs ?? right.memory.createdAt) - (left.memory.sourceTs ?? left.memory.createdAt))
	const lines: string[] = []
	const usedSources = new Set(coveredSources)
	for (const {memory, source, scope} of ordered) {
		if (scope !== "communication" && !(scope === "address" && useAddress) && !(scope === "preference" && asked)) continue
		if (coveredIds.has(memory.id) || (source?.id && usedSources.has(source.id)) ||
			coveredText.some(text => textMentionsMemory(text, memory))) continue
		const line = `- ${{address: "称呼", communication: "沟通偏好", preference: "已确认偏好"}[scope]} · ${memory.content}`
		if ([header, ...lines, line].join("\n").length > 300) continue
		lines.push(line)
		if (source?.id) usedSources.add(source.id)
		if (lines.length === 4) break
	}
	return lines.length ? [header, ...lines].join("\n") : ""
}

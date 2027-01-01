import type {MemoryItem} from "./core"
import {factualClauses} from "./evidence"
import {maskQuotedText} from "./factText"
import {quietRequest, quietState, quietWindow} from "../chat/quiet"

export type GoalOutcome = NonNullable<MemoryItem["goalOutcome"]>
type GoalStatement = {quote: string; outcome: GoalOutcome}
type GoalDecision = {id: string; reason: string; quote?: string; outcome?: GoalOutcome}

// Skip a reminder without starting a cooldown. Direct questions about a goal still use normal recall.
const privateTopic = /隐私|保密|别提|别问|不想提|生病|住院|手术|复诊|抗癌|抑郁|焦虑|心理治疗|怀孕|备孕|分手|离婚|欠款|还债|自伤|自杀|去世|丧亲/
const needsSpace = /(?:别|不要|不用|不想|先不|不再).{0,6}(?:打扰|说话|聊天|再问|追问|问我|提醒|关心|催|提起|聊|谈)|(?:想|要|让我|需要|请|先)(?:一个人)?(?:安静|静一静|静静|独处)|心情(?:很|不太)?(?:差|糟|不好)|难过|好累|很累|崩溃|压力很大|只想倾诉|只听我说|只(?:回答|说|给)|别展开/

export const allowGoalReminder = (text: string, goal = false): boolean => {
	if (quietRequest(text) === "pause") return false
	if (goal) return !privateTopic.test(text) && !needsSpace.test(text)
	const own = maskQuotedText(text).split(/[。！？!?；;\n]/)
		.filter(s => !/^(?:我(?:的)?)?(?:同事|朋友|爸爸|妈妈|他|她|别人|有人)|(?:电影|小说|剧)里的(?:主角|角色)/.test(s.trim()))
		.join("。")
	if (privateTopic.test(own)) return false
	const current = own.replace(/[^。]*?(?:已经好多了|今天好多了|缓过来了|(?:就|已经)好了)/g, "")
	return !needsSpace.test(current)
}

/** During a pause only a new, direct question can ask for a goal. A reranker may have chosen one earlier. */
export const asksAboutGoal = (query: string, goal: MemoryItem): boolean =>
	/吗|[？?]|怎么|怎样|多少|什么|哪些|如何|还记得/.test(query) &&
	(query.includes(goal.content) || /我(?:的)?(?:项目|目标|计划)/.test(query)) && quietRequest(query) !== "pause"

export const allowAmbientAfterChat = (messages: readonly {role: string; content: string; ts: number; origin?: string}[],
	state = quietState(messages)): boolean => {
	const now = Date.now()
	if (state.quietUntil) return false
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		if (message.role === "user" && message.origin !== "touch") {
			return now - message.ts >= quietWindow || quietRequest(message.content) === "pause" || allowGoalReminder(message.content)
		}
	}
	return true
}

const abandoned = /放弃了|(?:不(?:再)?做了|不(?:再)?打算.{0,40}了|没必要了|算了不弄了|不(?:再)?(?:弄|继续|坚持|参加)了)$/
const finishedVerb = "完成|做完|考完|结束|搞定|达成|跑完|读完|写完"
const completed = new RegExp(`(?:已(?:经)?(?:${finishedVerb})|(?:${finishedVerb})了)`)
const partial = "部分|一半|一小段|一部分"
const uncertainCompletion = new RegExp([
	`(?:没|未|快|差点|就要|即将|还差|能不能|不想|不会|不肯|(?:${partial})).{0,8}(?:${finishedVerb}|放弃)`,
	`(?:计划|准备|打算|希望)(?:尽快|先|明天|今天|下周|马上)?(?:${finishedVerb}|放弃)`,
	`(?:${finishedVerb})(?:了)?(?:${partial})`,
].join("|"))
const otherSubject = /^(?:我(?:的)?(?:朋友|同事|家人|爸爸|妈妈|哥|姐|弟|妹|孩子|对象)|他|她|同事|朋友|家人|别人|爸爸|妈妈)/

export const goalStatements = (text: string): GoalStatement[] =>
	factualClauses(text, true).flatMap<GoalStatement>(quote => {
		if (otherSubject.test(quote) || uncertainCompletion.test(quote)) return []
		const dropped = abandoned.test(quote), done = completed.test(quote)
		return dropped === done ? [] : [{quote, outcome: dropped ? "abandoned" : "completed"}]
	})

export const goalHistoryLabel = (outcome?: GoalOutcome): string =>
	outcome === "completed" ? "目标完成于" : outcome === "abandoned" ? "目标放弃于" : "作废于"

export const buildLlmGoalDonePrompt = (
	goals: {id: string; content: string}[],
	userText: string,
	recent: {role: string; content: string}[] = [],
): string => {
	const ctx = recent.length
		? recent.map(m => `${m.role === "user" ? "主人" : "Nori"}: ${String(m.content ?? "").replace(/\s+/g, " ").slice(0, 100)}`).join("\n")
		: "(无)"
	return [
		"你在维护「陪着你的事」这份目标清单。判断主人**刚刚这句话**是否表示某个目标已经收尾。",
		"",
		"【什么算收尾】(只有这两种)",
		"- 已完成: 明确说做完了/考完了/结束了/搞定了/达成等;",
		"- 已放弃: 明确说不做了/放弃了/不打算了/没必要了/算了不弄了等。",
		"",
		"【哪些情况继续保留】",
		"- 只是提到、聊到、问进度 (如\"还在弄\"/\"快了\"/\"最近有点忙\");",
		"- 只是抱怨、情绪、玩笑、反问;",
		"- 含糊不清、你不确定 —— 不确定就不要删，也不要标为结束。",
		"",
		"【输出要求】",
		"- 只输出 JSON，格式：{\"done\":[{\"id\":\"目标id\",\"outcome\":\"completed\",\"quote\":\"用户原文分句\"}]}。",
		"- 每个目标分别填写 completed（完成）或 abandoned（放弃）。quote 逐字复制当前消息里结束这个目标的完整分句。",
		"- 没有收尾的目标就输出 {\"done\":[]};",
		"- id 只能用下面清单里给出的, **不要编造**。",
		"",
		"【目标清单 (只能引用这些 id)】",
		goals.length ? goals.map(g => `${g.id} | ${g.content}`).join("\n") : "(无)",
		"",
		"【最近对话 (只用于理解指代)】",
		ctx,
		"",
		"【主人刚刚说】",
		userText,
	].join("\n")
}

/** Accept fenced JSON and legacy ID-only responses. */
export const parseLlmGoalDone = (raw: string, validIds: Set<string>): GoalDecision[] => {
	let text = String(raw ?? "").trim()
	const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
	if (fence) text = fence[1].trim()
	let arr: unknown = null
	const oStart = text.indexOf("{")
	const oEnd = text.lastIndexOf("}")
	if (oStart !== -1 && oEnd > oStart) {
		try {
			const obj = JSON.parse(text.slice(oStart, oEnd + 1)) as Record<string, unknown>
			const candidate = obj.done ?? obj.finished ?? obj.completed ?? obj.goals
			if (Array.isArray(candidate)) arr = candidate
		} catch { /* 落到数组解析 */ }
	}
	if (!Array.isArray(arr)) {
		const aStart = text.indexOf("[")
		const aEnd = text.lastIndexOf("]")
		if (aStart !== -1 && aEnd > aStart) {
			try {
				const candidate = JSON.parse(text.slice(aStart, aEnd + 1))
				if (Array.isArray(candidate)) arr = candidate
			} catch { /* 忽略 */ }
		}
	}
	if (!Array.isArray(arr)) return []
	const out: GoalDecision[] = []
	const seen = new Set<string>()
	for (const item of arr) {
		// 允许元素是纯 id 字符串, 也允许 {id, reason}
		const id = typeof item === "string"
			? item.trim()
			: String((item as Record<string, unknown>)?.id ?? "").trim()
		if (!id || !validIds.has(id) || seen.has(id)) continue
		seen.add(id)
		const fields = typeof item === "object" && item !== null ? item as Record<string, unknown> : {}
		const {outcome, quote} = fields
		if (outcome !== undefined || quote !== undefined) {
			if ((outcome !== "completed" && outcome !== "abandoned") || typeof quote !== "string" || !quote.trim()) continue
			out.push({id, reason: "", outcome, quote: quote.trim().replace(/[。！!；;]+$/, "").trimEnd()})
		} else {
			out.push({id, reason: String(fields.reason ?? "").slice(0, 60)})
		}
	}
	return out
}

/** Each closure must be backed by one distinct, explicit statement from the current message. */
export const resolvedGoalOutcomes = (
	raw: string, goals: readonly Pick<MemoryItem, "id" | "content">[], statements: readonly GoalStatement[],
): Map<string, GoalOutcome> => {
	const hits = parseLlmGoalDone(raw, new Set(goals.map(goal => goal.id)))
	const matched = hits.flatMap(({id, quote, outcome}) => {
		const statement = quote ? statements.find(s => s.quote === quote && s.outcome === outcome)
			: goals.length === 1 && statements.length === 1 ? statements[0] : undefined
		if (!statement) return []
		// An explicitly named goal takes precedence over the model's inferred referent.
		const named = goals.filter(goal => statement.quote.includes(goal.content))
		if (named.length === 1 && named[0].id !== id) return []
		return [{id, statement}]
	})
	return new Map(matched.filter(hit => matched.filter(other => other.statement === hit.statement).length === 1)
		.map(({id, statement}) => [id, statement.outcome]))
}

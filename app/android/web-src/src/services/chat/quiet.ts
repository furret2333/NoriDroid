import {maskQuotedText} from "../memory/factText"
import {textFingerprint} from "../memory/evidence"
import {eventExpiry} from "../memory/events"

export interface QuietState {
	/** Ambient silence and reminder permissions can be resumed independently. */
	quietUntil?: number
	remindersUntil?: number
	quietGoals?: {key: string; until: number}[]
}
type Turn = QuietState & {role: string; content: string; ts?: number; utcOffsetMinutes?: number; origin?: string; placeholder?: boolean}
export const quietWindow = 30 * 60_000
const indefinite = Number.MAX_SAFE_INTEGER

// Only the scope and a fingerprint survive journal compression. Do not keep another copy of goal text.
const topicKey = (raw: string): string => {
	const topic = raw.normalize("NFKC").toLowerCase().replace(/\s+/g, "")
		.replace(/^(?:我(?:的)?|关于|那个|这个|去|要)+/, "").replace(/(?:了|啦|吧|啊|呀|哦|好吗|好不好)+$/, "")
		.replace(/(?:这件事|的事|这[个项]目标|的目标|的进度|的进展|的提醒)$/, "")
		.replace(/^练习/, "练")
	if (!topic || /^(?:所有|任何|全部)?(?:目标|计划|进度|进展|提醒|事情|这件事|这些|这个|一下|了)$/.test(topic)) return ""
	return textFingerprint(topic)
}
export const goalPaused = (state: QuietState, content: string): boolean => {
	if (state.remindersUntil) return true
	const key = topicKey(content)
	return !!key && !!state.quietGoals?.some(row => row.key === key)
}

const requestPrefix = /^(?:我们|咱们|我|你|请你?|麻烦你?|现在|今天|今晚|最近|暂时|先|真的|就|只|也|还是|还|以后|往后|今后|将来|从今以后|从现在起|永远|再也|都|希望你){0,8}/
const stop = /^(?:能不能|能否)?(?:别|不要|不用|不想|不需要|不再|不)(?:再|来|被|主动|一直|继续|跟我|和我|给我|对我|反复|总是){0,4}(?:打扰|说话|问|追问|提醒|关心|催促?|提(?:起)?(?!供|交|前|升|高|取|出|示|醒别人)|聊|谈)/
const space = /^(?:想要?|要|需要|让我)?(?:一个人|自己)?(?:(?:安静|清静)(?:一下|一会儿?|点|些|了|吧|$)|静一静|静静|独处|待一?会儿?)|^给我留一?点空间/
const resume = /^(?:可以(?:和我|跟我|再|继续|主动)?(?:聊|说话|问|提醒|关心|搭话|打扰|提目标)|恢复(?:聊天|目标提醒|关心|搭话|提醒|(?=.{1,32}的提醒))|继续(?:聊|说|问|提醒)|陪我聊|聊聊吧|聊一聊吧|不需要安静了|不用再?安静了)/
const resumeAll = /^(?:(?:可以)?恢复(?:全部|所有)(?:的)?(?:目标|计划)?(?:的)?提醒|(?:所有|全部)(?:目标)?提醒都?恢复|(?:可以|继续)提醒我(?:全部|所有)的?(?:目标|计划))(?:了|吧|啦)?$/
type Request =
	| {action: "pause"; key: string; duration: "day" | "indefinite" | "short"; reminders: boolean}
	| {action: "resume"; scope: "chat" | "reminders" | "all"}
	| {action: "resume"; scope: "goal"; key: string}

const consent = (clause: string): Request | undefined => {
	if (/吗|能不能|可不可以|不可以|不要|别再|不用提醒/.test(clause)) return
	if (resumeAll.test(clause)) return {action: "resume", scope: "all"}
	const verb = resume.exec(clause)?.[0]
	if (!verb) return
	// “可以问我了” only resumes conversation. A named reminder needs its own opt-in.
	if (!/提醒|提目标/.test(verb) && !/^恢复.+的提醒/.test(clause)) return {action: "resume", scope: "chat"}
	const key = topicKey(clause.slice(verb.length))
	return key ? {action: "resume", scope: "goal", key} : {action: "resume", scope: "reminders"}
}

const requests = (text: string): Request[] => {
	const result: Request[] = []
	for (const sentence of maskQuotedText(text).match(/[^。！？!?；;\n]+[?？]?/g) ?? []) {
		if (/如果|假如|比如|举例|台词|开玩笑|转述|说过|(?:他|她|朋友|同事|妈妈|爸爸|有人|别人)说/.test(sentence)) continue
		const asking = /[?？]$/.test(sentence)
		for (const part of sentence.replace(/[?？]$/, "").split(/[，,]/)) {
			const raw = part.trim().replace(/^\[图片\]\s*/, "")
			const body = raw.replace(requestPrefix, "")
			const front = /^([^，,。\0]{2,32}?)(?:这件事|这个目标|就)(?:先)?((?:别|不要|不用)(?:再)?(?:提|问|催|提醒)了?)$/.exec(body)
			const clause = front?.[2] ?? body
			const match = stop.exec(clause) ?? space.exec(clause)
			if (!match) {
				if (asking) continue // A question can request a pause but cannot authorize a restart.
				const action = consent(clause)
				if (action) result.push(action)
				continue
			}
			const prefix = raw.slice(0, raw.length - body.length)
			const lasting = /以后|今后|往后|将来|永远|再也|从现在起/.test(prefix) ||
				/[，,]\s*(?:以后也是|等我自己(?:说|提))/.test(sentence) ||
				/^(?:别|不要)再(?:问|提).+(?:的进度|的进展|这个目标)了?$/.test(clause)
			const duration = /今天|今晚/.test(prefix) ? "day" : lasting ? "indefinite" : "short"
			const reminders = /提醒|催|提起|提$|问|关心|目标/.test(match[0])
			const key = reminders && duration !== "short" ? topicKey(front?.[1] ?? clause.slice(match[0].length)) : ""
			result.push({action: "pause", key, duration, reminders})
		}
	}
	return result
}

export const quietRequest = (text: string): Request["action"] | undefined => {
	const found = requests(text)
	return found[found.length - 1]?.action
}

/** Replay in journal order. A short break cannot shorten an existing day-long pause. */
export const quietState = (messages: readonly Turn[], now = Date.now()): QuietState => {
	let until = 0
	let remindersUntil = 0
	const goals = new Map<string, number>()
	for (const m of messages) {
		if (m.role === "system" && m.placeholder) {
			if (Number.isFinite(m.quietUntil)) until = Math.max(until, m.quietUntil!)
			if (Number.isFinite(m.remindersUntil)) remindersUntil = Math.max(remindersUntil, m.remindersUntil!)
			else if (m.quietUntil === indefinite) remindersUntil = indefinite // legacy permanent opt-out
			if (Array.isArray(m.quietGoals)) for (const row of m.quietGoals) {
				if (typeof row?.key === "string" && Number.isFinite(row.until) && row.until > now) goals.set(row.key, row.until)
			}
		}
		if (m.role !== "user" || m.origin === "touch" || !m.ts || !Number.isFinite(m.ts) || m.ts > now) continue
		for (const request of requests(m.content)) {
			if (request.action === "resume") {
				if (request.scope === "goal") goals.delete(request.key)
				else {
					until = 0
					if (request.scope !== "chat") remindersUntil = 0
					if (request.scope === "all") goals.clear()
				}
				continue
			}
			const {key, duration} = request
			const end = duration === "day" ? eventExpiry("今天", m.ts, m.utcOffsetMinutes) :
				duration === "indefinite" && request.reminders ? indefinite : m.ts + quietWindow
			if (end <= now) continue
			if (key) goals.set(key, Math.max(goals.get(key) ?? 0, end))
			else {
				until = Math.max(until, end)
				if (duration !== "short" && request.reminders) remindersUntil = Math.max(remindersUntil, end)
			}
		}
	}
	return {...(until > now ? {quietUntil: until} : {}),
		...(remindersUntil > now ? {remindersUntil} : {}),
		...(goals.size ? {quietGoals: [...goals].map(([key, until]) => ({key, until}))} : {})}
}

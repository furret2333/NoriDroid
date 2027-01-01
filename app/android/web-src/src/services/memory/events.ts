import type {MemoryItem} from "./core"

// Keep the subject and the user's own time words. “最近喜欢上…” can still be a lasting preference.
const scoped = /^(?:我(今天|今晚|这周|本周|最近|这两天|这几天|暂时)|(今天|今晚|这周|本周|最近|这两天|这几天|暂时)我)(?:先|也|(?:很|有点)(?!累)|只|暂时|又|还是|改成)?(.{1,60})$/u
const inquiry = /^想(?:知道|问|请教|说的是|起|了想|一想|想看|到)|怎么|如何|什么|是否|哪[个里]|[?？]|(?:吗|呢|么)$/
// An explicit personal change without a date is a present choice, never a long-term preference.
const changed = /^我(?:现在|还是|又|改成|决定还是|突然|改主意了|改变主意了)(?:还是|又)?((?:不太想|不想|想|不愿意|愿意|不打算|打算).+)$/u
export const temporaryInquiry = (clause: string): boolean => {
	const rest = scoped.exec(clause)?.[3] ?? changed.exec(clause)?.[1]
	return !!rest && inquiry.test(rest)
}
const together = /^(?:去年|上次|昨天|之前|曾经|那次)?(?:我和(?:你|Nori|诺里)|咱俩)(?:一起)?(?:完成了|做完了|解决了|参加了|试过|去过|聊过|看过|做了|玩过|排查了).{1,60}$/iu

export const temporaryIntent = (clause: string) => {
	const match = scoped.exec(clause)
	const rest = match?.[3] ?? changed.exec(clause)?.[1]
	if (!rest || inquiry.test(rest)) return
	const predicate = /^(不太想|不想|想|不愿意|愿意|不方便|不打算|打算|没心情|不喜欢|需要休息|(?:很|好|有点)累|累了|心情不好|压力很大)(.{0,50})$/u.exec(rest)
	if (!predicate) return
	const [, verb, tail] = predicate
	const action = tail.replace(/了[呀吧啊]?$|[呀吧啊]$/, "").replace(/^再/, "").trim()
	const opposed = /^(?:不太|不)?(?:想|愿意|打算)$/.test(verb)
	return {period: match?.[1] ?? match?.[2] ?? "今天", implicit: !match, negative: verb.startsWith("不"),
		key: opposed && action ? verb.replace(/^不太?/, "") + action : ""}
}
export const temporaryPeriod = (clause: string): string | undefined => temporaryIntent(clause)?.period
export const sharedExperience = (clause: string, manual = false): boolean =>
	together.test(manual ? clause.replace("我们一起", "咱俩一起") : clause) &&
	!/什么|哪[里个次天]|怎么|是否|有没有|并没有|记错|记不清|好像|似乎|才怪/.test(clause)

export const isContextEvent = (clause: string): boolean => !!temporaryPeriod(clause) || sharedExperience(clause)

const day = 86400000
export const eventExpiry = (period: string, at: number, offset?: number): number => {
	if (!Number.isFinite(at) || at <= 0) return 0
	if (period === "最近" || period === "这几天" || period === "暂时") return at + 7 * day
	const local = at + (offset !== undefined && Number.isInteger(offset) && Math.abs(offset) <= 840 ? offset * 60000 : 0)
	const days = period === "这周" || period === "本周" ? 7 - (new Date(local).getUTCDay() + 6) % 7 : period === "这两天" ? 2 : 1
	return at + days * day - local % day
}
/** Expiry affects selection only. Reading, summarizing and reinforcing cannot renew a wish. */
export const withinEventWindow = (item: MemoryItem, now = Date.now()): boolean => {
	if (item.sourceKind === "manual") return true
	const period = temporaryPeriod(item.content)
	if (!period) return true
	const at = item.sourceTs ?? item.createdAt
	const offset = item.sourceMessages?.find(s => s.ts === at)?.utcOffsetMinutes
	return now >= at && now < eventExpiry(period, at, offset)
}

import {subjectHints} from "./subjects"

export interface RecallTurn {role: string; content: string; error?: boolean}
export interface RecallQuery {search: string; contextTurns: number; unresolved: boolean}

/** Attribute-only questions can lose all searchable tokens. Preserve their category constraint. */
export const preferenceQuestion = (query: string) => {
	const subject = subjectHints(query)
	if (!(subject.self || subject.roles.length || subject.names.length) || /^(?:最)?(?:喜欢|爱喝|爱吃)/.test(query.trim())) return
	const match = /(?:最)?(?:喜欢|爱喝|爱吃)(?:什么|啥|哪些)(东西|动物|宠物)?[呀呢啊吗？?。！!\s]*$/.exec(query)
	if (!match) return
	const animal = match[1] === "动物" || match[1] === "宠物"
	return (item: {content: string; kw?: readonly string[]}) =>
		/喜欢|爱喝|爱吃/.test(item.content) && (!animal || item.kw?.some(word => /^(动物|宠物)$/.test(word)) ||
			/喜欢(?:小|大)?(?:动物|宠物|猫咪?|狗狗?|兔子?|仓鼠|鹦鹉|鸟|鱼|马|熊猫|海豚|狐狸|松鼠|刺猬|乌龟)(?:呀|啊|了)?$/.test(item.content))
}

/** Local injection needs evidence for every requested qualifier. The model can
 * still review sparse records separately, e.g. a title without its genre. */
export const mediaHint = (query: string) => {
	const text = query.trim().replace(/[吗呢呀啊吧？?。！!]+$/, "")
	const match = /(影片|电影|片子|游戏|手游|网游|单机|作品|新作|大作)(?:推荐|有哪些|有哪几部|有哪几款|有什么推荐|有推荐|怎么样)?$/.exec(text)
	if (!match) return
	const prefix = text.slice(0, match.index)
	const noun = match[1]
	if (/作品|新作|大作/.test(noun) && !/玩|开放世界|角色扮演|回合制|动作冒险|即时战略|沙盒|卡牌|解谜|音游/.test(prefix)) return
	const film = /影片|电影|片子/.test(noun)
	const title = prefix.match(/[《“「]([^》”」]+)[》”」]/)?.[1]
	const blocked = /别|不要|不想|不喜欢|除了|朋友|他|她|票|公司|股价|新闻|开发|账号|攻略|定义|什么意思|制作|剪辑|版权/.test(prefix)
	// Remove request wording only. Keep vendor, genre and intended audience
	// distinct so a matching vendor cannot stand in for a missing genre.
	const terms = prefix.replace(/^(?:请你|请|帮我|给我|可以|能不能|你能|能|我|再|有点|最近|今天|想看|想玩|推荐|重温|聊聊|说说|爱看|常看|爱玩|常玩|玩过|喜欢|最喜欢|看|玩)+/, "")
		.split(/(?:一|那|这)(?:部|款|个)|适合|题材|类型|类的|的|[\s，,、]+/)
		.filter(term => term && !/^(?:有趣|好看|好玩|有意思|精彩)$/.test(term))
	if (/手游|网游|单机/.test(noun)) terms.push(noun)
	const fallback = !terms.length && !blocked && /想看|想玩|推荐|重温|再看|爱看|常看|看一部|爱玩|常玩/.test(text)
	const category = film ? /电影|影片|片子|片$|喜欢看|爱看|常看/ : /游戏|手游|网游|单机|喜欢玩|爱玩|常玩/
	const matches = (item: {type: string; content: string; kw?: readonly string[]}): boolean => {
		if (item.type !== "preference") return true
		const evidence = [item.content, ...(item.kw ?? [])]
		if (title) return evidence.some(s => s.includes(title))
		if (blocked || /不喜欢|讨厌|不爱|不玩|不看/.test(item.content)) return false
		const owner = subjectHints(item.content)
		if (owner.roles.length || owner.names.length || /^(?:他|她|别人)/.test(item.content)) return false
		if (!evidence.some(s => category.test(s))) return false
		return terms.every(term => evidence.some(s => s.toLowerCase().includes(term.toLowerCase())))
	}
	return {film, matches, fallback}
}

/** A shared word is not a reason to attach personal tastes to an administrative task. */
const impersonalRecallQuery = (query: string): boolean =>
	/(?:天气|气温|天气预报).{0,8}(?:怎么样|如何|多少|怎样|几度)/.test(query) ||
	/(?:票|证件|证书|账号|密码|设备|电脑|手机).{0,8}(?:丢了|遗失|补办|重装|找回|维修|修理)/.test(query)

export const recallIntentMatches = (query: string, item: {type: string; content: string}): boolean =>
	!impersonalRecallQuery(query) || (item.type !== "preference" && item.type !== "relationship" &&
		!/喜欢|讨厌|最爱|偏爱|有个朋友|朋友叫/.test(item.content))
const REFERENCE = /(?:她|他|它)(?:呢|的|对|喜欢|现在|怎么样|还|叫)|^(?:她|他|它)[？?。！!]*$|(?:那|这)(?:个|件|项|部|只|场)(?:项目|事|工作|计划|电影|游戏|考试|宠物)|^(?:后来|然后|接着)呢/
const PROJECT = /项目|开发|工程|计划|论文|备考|考研|研究/
const EXPLICIT = /[A-Za-z][A-Za-z0-9_-]{2,}|[“「《][^”」》]{2,30}[”」》]/

/** At most six recent turns, 240 chars per user turn; assistants cannot invent an anchor. */
export const buildRecallQuery = (query: string, recent: readonly RecallTurn[] = []): RecallQuery => {
	const base = {search: query, contextTurns: 0, unresolved: false}
	if (!REFERENCE.test(query)) return base
	const hints = subjectHints(query)
	if (hints.names.length || hints.roles.length || EXPLICIT.test(query)) return base
	// “星际穿越这部电影” already names its object; “这部电影” does not.
	const refAt = query.search(REFERENCE)
	const prefix = query.slice(0, refAt).replace(/^(?:再聊聊|聊聊|说说|关于|请问|我(?:的)?)/, "").trim()
	if (prefix.length >= 2) return base
	const turns = recent.slice(-6).filter(m => !m.error && (m.role === "user" || m.role === "assistant"))
	const tail = turns[turns.length - 1]
	if (tail?.role === "user" && tail.content === query) turns.pop()
	const last = [...turns].reverse().find(m => m.role === "user")
	if (!last || last.content.length > 240 || /换个话题|换话题|不聊这个|先不说|另外一件事/.test(last.content)) return {...base, unresolved: true}
	const anchor = last.content.trim()
	const subjects = subjectHints(anchor)
	const entities = anchor.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) ?? []
	if (subjects.roles.length > 1 || /(?:和|与|还有|、).{0,12}(?:项目|朋友|同事|妈妈|爸爸)/.test(anchor) || new Set(entities).size > 1) return {...base, unresolved: true}
	let valid = false
	if (/她/.test(query)) valid = /妈妈|母亲|姐姐|妹妹|女朋友|女友|老婆|她/.test(anchor)
	else if (/他/.test(query)) valid = /爸爸|父亲|哥哥|弟弟|男朋友|男友|老公|他/.test(anchor)
	else if (/项目|计划|那件事|这件事/.test(query)) valid = PROJECT.test(anchor) && (entities.length === 1 || subjects.names.length === 1 || /[“「《]/.test(anchor))
	else if (/它|那只|这只/.test(query)) valid = /猫|狗|宠物/.test(anchor) || (PROJECT.test(anchor) && entities.length === 1)
	else if (/那部|这部/.test(query)) valid = /电影|影片|[《“「]/.test(anchor)
	if (!valid) return {...base, unresolved: true}
	// Preserve the entire short source clause, including subject, negation and time.
	return {search: `${anchor}；${query}`, contextTurns: 1, unresolved: false}
}

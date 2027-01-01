import {maskQuotedText} from "../memory/factText"

export const styleNames = {
	natural: "自然", listen: "听我说说", solve: "帮我想办法", discuss: "认真讨论",
	casual: "陪我闲聊", create: "一起创作", quiet: "安静陪我",
} as const
export type ReplyMode = keyof typeof styleNames
export interface ReplyStyle {
	mode: ReplyMode
	questions: boolean
	speech: boolean
	length: string
	text: boolean
	ambient: boolean
}
export const silenceKey = "nori.chat.silence.v1"
export const readSilence = (): boolean => {
	try { return localStorage.getItem(silenceKey) === "1" }
	catch { return false }
}
const descriptions: Record<ReplyMode, string> = {
	natural: "按本轮需要自然回应。意图不清先短短回应，必要时最多问一个具体问题。",
	listen: "先接住感受，听对方讲。不给建议、不劝解、不列步骤。",
	solve: "直接给可执行、能看到结果的具体步骤。",
	discuss: "认真区分观点和依据，说清不确定之处。必要时只问一个具体问题。",
	casual: "轻松接话，像朋友随口聊天，不分析、不布置任务。",
	create: "一起创作，提出一个可以试的具体版本，让用户决定是否保留。",
	quiet: "",
}

export const silenceCommand = (text: string): boolean | undefined => {
	if (/^(?:请)?(?:全局安静|全局静音|所有窗口都?(?:安静|静音)|两个窗口都?(?:安静|静音)|都别说话)[吧了。！!]*$/.test(text)) return true
	if (/^(?:解除全局(?:安静|静音)|恢复说话|可以说话了)[吧了。！!]*$/.test(text)) return false
}

/** 只接受直接表达的本轮要求。排队项持有值对象，不回写人设和长期偏好。 */
export function replyStyle(selected: ReplyMode, text = "", previous?: ReplyStyle): ReplyStyle {
	let mode = selected
	let noQuestions = false
	let muted = false
	let single = false
	const direct = maskQuotedText(text)
	for (const raw of direct.split(/[。！!；;，,\n]/)) {
		const part = raw.trim().replace(/^(?:这次|现在|请你?|就|先|我想让你|麻烦你){0,4}/, "")
		if (/^继续刚才的[吧啊]?$/.test(part) && previous?.text) return {...previous}
		if (/^(?:别给建议|不要给我?建议|别给我建议|听我说说|只听我说)/.test(part)) mode = "listen"
		if (/^(?:直接给(?:我)?步骤|帮我想办法|只说一步)/.test(part)) mode = "solve"
		if (/^认真讨论/.test(part)) mode = "discuss"
		if (/^陪我闲聊/.test(part)) mode = "casual"
		if (/^一起创作/.test(part)) mode = "create"
		if (/^(?:安静陪我|安静地陪我|别回复|不用回复|不要回复|别说话了)[吧啊了]*$/.test(part)) mode = "quiet"
		if (/^(?:今天|今晚)?(?:别问|不要问|别追问|不用问|不要追问|不问进度)/.test(part)) noQuestions = true
		if (/^(?:别朗读|不要朗读|不用朗读|只回文字|别出声)/.test(part)) muted = true
		if (/^只说一步/.test(part)) single = true
	}
	const enabled = mode !== "quiet"
	return {
		mode, text: enabled, speech: enabled && !muted,
		questions: enabled && !noQuestions && !single && mode !== "listen",
		ambient: enabled && !noQuestions && mode !== "listen",
		length: single ? "只说一步" : mode === "listen" || mode === "casual" ? "一两句" : "简短为主",
	}
}

export function stylePrompt(style: ReplyStyle): string {
	if (!style.text) return ""
	return "【仅本轮回应方式】" + descriptions[style.mode] + style.length + "。" +
		(style.questions ? "最多问一个问题。" : "不提问，也不在收尾追问。") +
		"不把本轮方式当成长期偏好。没有收到新版图片时不得声称见过新版。"
}

import {subjectMatches} from "./subjects"
import {isContextEvent, sharedExperience, temporaryInquiry} from "./events"
import {factAssertions, hasQuotation, maskQuotedText, quotedPreference} from "./factText"
/** Conservative factuality checks for automatic writes, not manual edits. */
const NON_FACT = /开玩笑(?:说|的|地|[，,。！!]|$)|开个玩笑|闹着玩|逗你|说笑|假如|假设|如果|要是|比方说|举个例子|据说|听说|转述|台词|角色扮演|并不是说|不是说|从没说|没有说|没说过|不是真的|并非事实|难道|难不成|谁说/
const HISTORICAL = /以前|曾经|过去|原来|当时|小时候/

export interface FactRange {start: number; end: number}
type FactSpan = FactRange & {text: string}

export const factualClauseSpans = (text: string, keepHistorical: boolean): FactSpan[] => {
	// Keep quote scope before splitting: punctuation inside a quotation cannot expose a fake “我”.
	const unquoted = maskQuotedText(text).replace(/^\[图片\] /, "     ")
	const result: FactSpan[] = []
	for (const sentenceMatch of unquoted.matchAll(/[^。！？!?；;\n]+[。！？!?；;]?/g)) {
		const sentence = sentenceMatch[0]
		if (NON_FACT.test(sentence)) continue
		// A reported claim stays reported across commas, not across a new independent sentence.
		if (/(?:他说|她说|朋友说|同事说|妈妈说|爸爸说|有人说|别人说|说过|问我|问你|声称|原话)/.test(sentence)) continue
		const parts = sentence.split(/[，,]/)
		const self = /^我(?:住在?|叫|喜欢|不喜欢|偏爱)[\p{L}\p{N}·\s]+$/u.test(parts[0].trim())
		let partStart = sentenceMatch.index
		for (const [index, part] of parts.entries()) {
			const offset = partStart
			partStart += part.length + 1
			if (/[？?]|(?:吗|么|呢)[。！!\s]*$/.test(part)) continue
			const raw = part.replace(/[。！!；;]$/, "").trimEnd()
			const visible = raw.trimStart().replace(/^[但而]是|^不过|^其实|^现在|^目前/, "").trimStart()
			if (!visible || /不叫|不住|不在|才怪|并非|不是|未必|可能|也许|大概/.test(visible) ||
				(!keepHistorical && HISTORICAL.test(visible))) continue
			const end = offset + raw.length
			const start = end - visible.length
			let clause = text.slice(start, end)
			if (index === 1 && self) clause = clause.replace(/^也(?=(?:不)?喜欢|偏爱)/, "我")
			if (/\0|[”」』》〉]/.test(visible) && !quotedPreference(clause)) continue
			result.push({text: clause, start, end})
		}
	}
	return result
}

export const factualClauses = (text: string, keepHistorical = false): string[] =>
	factualClauseSpans(text, keepHistorical).map(span => span.text)

/** A deterministic rule may only use a match at the user's own clause boundary. */
export const ruleMatchAllowed = (clause: string, index: number): boolean => {
	const before = clause.slice(0, index).trim()
	return !before || /^(?:对了|对|嗯|嗯嗯|其实|不过|但是|请|请你|帮我|一定要|永远|一直|记住[：:，,\s]*)$/.test(before)
}

export interface FactSource {
	id: string
	ts?: number
	revision?: number
	utcOffsetMinutes?: number
	textVersion?: string
	ranges?: FactRange[]
}
export interface EvidenceMessage {role: string; content: string; id?: string; ts?: number; utcOffsetMinutes?: number; origin?: string; revision?: number}

export const readFactSources = (raw: unknown): FactSource[] | undefined => {
	if (!Array.isArray(raw)) return undefined
	return raw.filter((source): source is FactSource => source && typeof source.id === "string" && source.id)
		.map(({ranges, ...source}) => Array.isArray(ranges) && ranges.every(range =>
			range && Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && range.start >= 0 && range.end > range.start)
			? {...source, ranges: ranges.map(({start, end}) => ({start, end}))} : source)
}

export const textFingerprint = (text: string): string => {
	let hash = 2166136261
	let second = 5381
	for (let i = 0; i < text.length; i++) {
		hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
		second = Math.imul(second, 33) ^ text.charCodeAt(i)
	}
	return `${text.length}-${(hash >>> 0).toString(16)}-${(second >>> 0).toString(16)}`
}

// Bind the exact clause to its position in the user message committed by chat trimming.
// The journal holds only this digest. The displayed text must come from an active memory.
export const experienceProof = (source: FactSource, range: FactRange, clause: string): string =>
	textFingerprint(JSON.stringify([source.id, source.ts, source.revision ?? 0, source.utcOffsetMinutes,
		source.textVersion, range.start, range.end, clause]))

export const trimmedExperienceProofs = (message: EvidenceMessage): {id: string; proof: string}[] => {
	if (!message.id || message.role !== "user" || (message.origin && message.origin !== "input") ||
		!Number.isFinite(message.ts) || message.ts! <= 0) return []
	const spans = factualClauseSpans(message.content, true).filter(span =>
		sharedExperience(span.text) && message.content.slice(span.start, span.end) === span.text)
	if (!spans.length) return []
	const source = {id: message.id, ts: message.ts, revision: message.revision,
		utcOffsetMinutes: message.utcOffsetMinutes, textVersion: textFingerprint(message.content)}
	return spans.map(span => ({id: source.id, proof: experienceProof(source, span, span.text)}))
}

export const matchesFactSource = (source: FactSource, message: EvidenceMessage): boolean =>
	message.id === source.id && message.role === "user" && message.origin !== "touch" &&
	(source.ts === undefined || source.ts === message.ts) &&
	(source.revision === undefined || source.revision === (message.revision ?? 0)) &&
	(source.textVersion === undefined || source.textVersion === textFingerprint(message.content))

/** Split only explicit, standalone claims. A dependent clause or unknown syntax leaves the source inseparable. */
export const independentFactSpans = (content: string): (FactRange & {text: string})[] => {
	const visible = maskQuotedText(content)
	if (NON_FACT.test(visible) || /[?？]|他|她|那个|这个|那里|这里|一起|以前|曾经|除了|因为|所以|可能|或者|同时|而且|并且|然后|但是/.test(visible)) return []
	const spans = [...visible.matchAll(/[^，,。！!；;\n]+/g)].flatMap(match => {
		const raw = content.slice(match.index, match.index + match[0].length)
		const text = raw.trim()
		const start = match.index + raw.length - raw.trimStart().length
		return text ? [{start, end: start + text.length, text}] : []
	})
	if (spans.length === 2 && /^[，,\s]+$/.test(content.slice(spans[0].end, spans[1].start))) {
		spans[1].text = spans[1].text.replace(/^也(?=(?:不)?喜欢|偏爱)/, "我")
	}
	return spans.length > 1 && spans.every(({text}) => quotedPreference(text)?.self || (
		/^我(?:住在?|叫|喜欢|不喜欢|偏爱)[\p{L}\p{N}·\s]+$/u.test(text) &&
		!/[我也]|住在|定居|居住|地址/.test(text.replace(/^我住在?/, "").replace(/^我/, "")) &&
		factualClauses(text).length === 1)) ? spans : []
}

export const mergeFactSources = (a: readonly FactSource[] = [], b: readonly FactSource[] = []): FactSource[] => {
	const sources = new Map<string, FactSource>()
	for (const source of [...a, ...b]) {
		const previous = sources.get(source.id)
		if (!previous) { sources.set(source.id, source); continue }
		const compatible = (!source.textVersion || !previous.textVersion || previous.textVersion === source.textVersion) &&
			(source.revision === undefined || previous.revision === undefined || source.revision === previous.revision)
		const ranges = new Map((compatible ? [...(previous.ranges ?? []), ...(source.ranges ?? [])] : [])
			.map(range => [`${range.start}:${range.end}`, range]))
		sources.set(source.id, {id: source.id, ts: previous.ts ?? source.ts,
			revision: previous.revision ?? source.revision,
			utcOffsetMinutes: previous.utcOffsetMinutes ?? source.utcOffsetMinutes,
			...(!compatible ? {textVersion: "conflict"} : ranges.size
				? {textVersion: previous.textVersion ?? source.textVersion, ranges: [...ranges.values()]}
				: {textVersion: previous.textVersion ?? source.textVersion})})
	}
	return [...sources.values()]
}

/** Every assertion must match a factual user clause. Persist offsets against the exact raw text. */
export const groundAutomaticFact = (content: string, messages: readonly EvidenceMessage[],
	mentions: (text: string, content: string) => boolean, window?: FactRange): {sourceMessages: FactSource[]; sourceTs: number} | null => {
	if (/[？?]/.test(maskQuotedText(content))) return null
	const users = messages.filter(m => m.role === "user" && m.origin !== "touch")
		.map(message => ({message, spans: factualClauseSpans(message.content, true)
			.filter(span => !window || (span.start >= window.start && span.end <= window.end))}))
	const assertions = factAssertions(content)
	if (!assertions.length) return null
	const matched = new Map<EvidenceMessage, Set<FactSpan>>()
	for (const assertion of assertions) {
		let supported = false
		const title = quotedPreference(assertion)
		if (!title && hasQuotation(assertion)) return null
		for (const {message, spans} of users) {
			const ranges = spans.filter(({text}) => {
				if (temporaryInquiry(text)) return false
				// Don't lose a time limit or substitute another participant during a model rewrite.
				if (isContextEvent(text) || isContextEvent(assertion)) return text === assertion
				const sourceTitle = quotedPreference(text)
				if (title || sourceTitle) return !!title && !!sourceTitle && title.value === sourceTitle.value &&
					title.negative === sourceTitle.negative && (!title.degree || title.degree === sourceTitle.degree)
				return (!HISTORICAL.test(text) || HISTORICAL.test(assertion)) && mentions(text, assertion) && subjectMatches(assertion, text) &&
					(!/不(?:再)?喜欢|讨厌|不爱/.test(text) || !/喜欢|喜爱|爱/.test(assertion) || /不(?:再)?喜欢|讨厌|不爱/.test(assertion))
			})
			if (!ranges.length) continue
			supported = true
			const previous = matched.get(message) ?? new Set()
			for (const range of ranges) previous.add(range)
			matched.set(message, previous)
		}
		if (!supported) return null
	}
	const sources: FactSource[] = []
	let sourceTs = 0
	for (const [message, spans] of matched) {
		const ts = Number.isFinite(message.ts) && message.ts! > 0 ? message.ts : undefined
		sourceTs = Math.max(sourceTs, ts ?? 0)
		if (!message.id) continue
		sources.push({id: message.id, ts,
			...(sharedExperience(content) ? {revision: message.revision ?? 0} : {}),
			utcOffsetMinutes: Number.isInteger(message.utcOffsetMinutes) && Math.abs(message.utcOffsetMinutes!) <= 840 ? message.utcOffsetMinutes : undefined,
			textVersion: textFingerprint(message.content),
			ranges: [...spans].map(({start, end}) => ({start, end}))})
	}
	return {sourceMessages: mergeFactSources(sources), sourceTs}
}

export const supportedAutomaticFact = (content: string, messages: readonly EvidenceMessage[], mentions: (text: string, content: string) => boolean): boolean =>
	groundAutomaticFact(content, messages, mentions) !== null

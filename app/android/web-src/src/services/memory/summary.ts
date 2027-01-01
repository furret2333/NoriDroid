import {genericSummaryTopic, memoryContentKey, MEM_SENTINEL, normalizeContent, parseBlockOutput, summaryIdFor, withoutGenericSummaryLines,
	type BlockOutput, type MemorySummary, type SummaryEvidence} from "./core"
import type {EvidenceMessage} from "./evidence"
import {citeTemporary} from "./temporaryContext"
import {summaryFactKeys} from "./lifecycle"

// The memory-block separator can split a fence that surrounds the whole reply.
const summaryBody = (raw: string): string => raw.trim()
	.replace(/^\x60{3}[\w-]*[ \t]*\r?\n/, "").replace(/\r?\n\x60{3}$/, "").trim()

/** Both response formats go through the same citation and source validation. */
export const parseStructuredSummary = (raw: string): BlockOutput | null => {
	if (!raw.trimStart().startsWith("{") && !raw.trimStart().startsWith("\x60\x60\x60")) return null
	try {
		const data = JSON.parse(summaryBody(raw))
		if (!Array.isArray(data?.summary) || !data.summary.length || data.summary.length > 4) return null
		const lines: string[] = []
		for (const entry of data.summary) {
			if (!Array.isArray(entry?.refs) || !entry.refs.length ||
				!entry.refs.every((id: unknown) => typeof id === "number" && Number.isSafeInteger(id) && id > 0) ||
				typeof entry.text !== "string" || !entry.text.trim() || /[\r\n]/.test(entry.text)) return null
			lines.push(`[${entry.refs.join(",")}] ${entry.text.trim()}`)
		}
		const block = parseBlockOutput(Array.isArray(data.items)
			? `${MEM_SENTINEL}\n${JSON.stringify({topic: data.topic, items: data.items})}` : "")
		return {...block, summaryText: lines.join("\n")}
	} catch {
		return null
	}
}

const summaryHeading = /^(?:#{1,6}\s+)?(?:\*\*)?【?\s*(?:第一部分\s*[:：]\s*)?(?:历史总结|对话总结|总结|摘要)\s*】?\s*[:：]?\s*(?:\*\*)?$/
const citationGroup = /(?:\*\*)?([\[［【])\s*(?:(?:引用|来源|原消息)\s*[:：]\s*)?([0-9０-９][0-9０-９\s,，、至–—-]*)([\]］】])(?:\*\*)?/
const leadingCitations = new RegExp(`^(?:${citationGroup.source}[ \t]*)+`)
const trailingCitations = new RegExp(`(?:[ \t]*${citationGroup.source})+$`)

const parseSummaryLine = (line: string, sourceCount: number) => {
	const content = line.replace(/^(?:[-*+•]|\d+[.)、])\s+/, "")
	const leading = leadingCitations.exec(content)?.[0] ?? ""
	const remainder = content.slice(leading.length)
	const trailing = trailingCitations.exec(remainder)
	const text = remainder.slice(0, trailing?.index).replace(/^\s*[:：]?\s*(?:(?:摘要|总结|概述)[：:]\s*)?/, "").trim()
	const references = `${leading}${trailing?.[0] ?? ""}`
	if (!references || citationGroup.test(text)) return "format" as const
	const numbers = new Set<number>()
	for (const [, open, list, close] of references.matchAll(new RegExp(citationGroup.source, "g"))) {
		if ("[［【".indexOf(open!) !== "]］】".indexOf(close!)) return "format" as const
		for (const entry of list!.normalize("NFKC").split(/[,、]/)) {
			const match = /^(\d+)(?:\s*[-–—至]\s*(\d+))?$/.exec(entry.trim())
			if (!match) return "format" as const
			const start = Number(match[1])
			const end = Number(match[2] ?? match[1])
			if (start < 1 || start > sourceCount || end < 1 || end > sourceCount) return "citation" as const
			if (end < start) return "range" as const
			for (let number = start; number <= end; number++) numbers.add(number)
		}
	}
	return {text, numbers: [...numbers]}
}

export const isGenericSummary = (text: string): boolean => !!text.trim() && !withoutGenericSummaryLines(text)
const excerptLine = /^(?:用户|主人|Nori)\s*(?:原话|节选|摘录)[：:]/i
export const needsSummaryRewrite = (text: string): boolean =>
	isGenericSummary(text) || text.split("\n").some(line => excerptLine.test(line.trim()))

export const summaryRepairRange = (summary: MemorySummary, messages: readonly EvidenceMessage[]): {start: number; batch: number} | null => {
	if (!needsSummaryRewrite(summary.content)) return null
	const match = /^sum-(\d+)-(\d+)(~[\w-]+)?$/.exec(summary.id)
	const batch = summary.msgCount
	if (!match || !Number.isInteger(batch) || batch < 1) return null
	const first = Number(match[1])
	const last = Number(match[2])
	if (first <= 0 || last < first) return null
	const candidates = messages.flatMap((message, index) => {
		if (message.ts !== first || messages[index + batch - 1]?.ts !== last || message.role === "system") return []
		const range = messages.slice(index, index + batch)
		if (range.some(source => !source.ts || source.ts < first || source.ts > last || source.role === "system")) return []
		return !match[3] || summaryIdFor(range, index) === summary.id ? [index] : []
	})
	if (candidates.length !== 1) return null
	const start = candidates[0]!
	return {start, batch}
}

const digits = "零一二三四五六七八九"
const normalizeSmallNumber = (value: string): string => {
	if (/^\d+$/.test(value)) return String(Number(value))
	const number = value.replace(/两/g, "二").replace(/〇/g, "零")
	if (number.length === 1 && digits.includes(number)) return String(digits.indexOf(number))
	const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(number)
	return tens ? String((tens[1] ? digits.indexOf(tens[1]) : 1) * 10 + (tens[2] ? digits.indexOf(tens[2]) : 0)) : value
}

// Normalize numerals only in clear temporal phrases, so everyday phrases like “有一点担心” stay prose.
const literalDetails = (text: string): string[] => {
	const normalized = text.normalize("NFKC")
		.replace(/((?:凌晨|早上|上午|中午|下午|傍晚|晚上|夜里)\s*)([零〇一二两三四五六七八九十\d]{1,3})(?=\s*[点时])/g,
			(_, period, hour) => period + normalizeSmallNumber(hour))
		.replace(/([零〇一二两三四五六七八九十\d]{1,3})\s*月\s*([零〇一二两三四五六七八九十\d]{1,3})\s*[日号]/g,
			(_, month, day) => `${normalizeSmallNumber(month)}月${normalizeSmallNumber(day)}日`)
	return [...normalized.matchAll(/(?:星期|礼拜|周|週)([一二三四五六日天])|\d+(?:\.\d+)?/g)]
		.map(match => match[1] ? "周" + match[1].replace("天", "日") : match[0])
}

const checkedSentences = (text: string, cited: readonly EvidenceMessage[]): {text: string; omitted: number} => {
	const details = new Set(cited.flatMap(source => literalDetails(source.content)))
	const userCited = cited.some(source => source.role === "user")
	const assistantCited = cited.some(source => source.role === "assistant")
	let omitted = 0
	let needsSubject = false
	const kept: string[] = []
	for (const sentence of text.match(/[^。！？!?]+[。！？!?]*/g) ?? [text]) {
		const current = sentence.trim()
		if (!current) continue
		const startsWithUser = /^(?:用户|主人)/.test(current)
		const startsWithAssistant = /^Nori\s*(?:回复|回应|建议|表示|提议|说明|解释|告诉)/i.test(current)
		if ((startsWithUser && !userCited) || (startsWithAssistant && !assistantCited) ||
			(needsSubject && !/^(?:用户|主人|Nori)/i.test(current)) || literalDetails(current).some(detail => !details.has(detail))) {
			omitted++
			needsSubject = true
			continue
		}
		kept.push(sentence)
		needsSubject = false
	}
	return {text: omitted ? kept.join("").trim() : text, omitted}
}

export const validateSummary = (raw: string, messages: readonly (EvidenceMessage | null)[]):
	{text: string; evidence: SummaryEvidence; omitted: number} | "empty" | "format" | "citation" | "range" | "source" | "excerpt" | "conflict" | "length" | "generic" => {
	const lines = summaryBody(raw).split("\n").map(line => line.trim()).filter(Boolean)
	if (summaryHeading.test(lines[0] ?? "")) lines.shift()
	if (!lines.length) return "empty"
	if (lines.length > 4) return "length"
	if (isGenericSummary(lines.join("\n"))) return "generic"
	const evidence: SummaryEvidence = {ids: [], keys: []}
	const result = new Set<string>()
	let omitted = 0
	for (const line of lines) {
		const parsed = parseSummaryLine(line, messages.length)
		if (typeof parsed === "string") return parsed
		const {text: original, numbers} = parsed
		const cited = numbers.map(number => messages[number - 1])
		if (!cited.every((message): message is EvidenceMessage => !!message)) return "source"
		if (!original) return "empty"
		const isExcerpt = (text: string): boolean => excerptLine.test(text) ||
			cited.some(source => normalizeContent(source.content) === normalizeContent(text))
		if (isExcerpt(original)) return "excerpt"
		if (isGenericSummary(original) || genericSummaryTopic(original)) continue
		const verified = checkedSentences(original, cited)
		omitted += verified.omitted
		const text = verified.text
		if (!text || (verified.omitted && isExcerpt(text))) continue
		const topic = /^话题[：:]\s*(.+)$/.exec(text)
		let rendered = text
		if (topic) {
			const terms = topic[1]!.replace(/[。.]$/, "").split(/[、，,]/).map(term => term.trim())
			const specific = terms.filter(term => !!term && !genericSummaryTopic(term))
			if (!specific.length) continue
			rendered = `聊到${specific.join("、")}。`
		}
		result.add(rendered)
		const temporary = citeTemporary(rendered, cited)
		if (temporary.length) (evidence.temporary ??= []).push(...temporary)
		for (const source of cited) {
			if (source.id) evidence.ids.push(source.id)
			evidence.keys.push(...summaryFactKeys(source.content), ...source.content.split(/[。！？!?；;\n]+/).filter(Boolean).map(memoryContentKey))
		}
	}
	const text = [...result].join("\n")
	if (!text) return omitted ? "conflict" : "generic"
	return text.length <= 200 ? {text, evidence, omitted} : "length"
}

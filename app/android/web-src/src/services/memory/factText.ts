const quotePairs: Readonly<Record<string, string>> = {
	'"': '"', "'": "'", "“": "”", "‘": "’", "「": "」", "『": "』", "《": "》", "〈": "〉",
}

const apostrophe = (text: string, index: number): boolean =>
	/['’]/.test(text[index]!) && /[a-z]/i.test(text[index - 1] ?? "") && /[a-z]/i.test(text[index + 1] ?? "")

const quoteEnd = (text: string, start: number): number => {
	const closing = [quotePairs[text[start]!]!]
	for (let i = start + 1; i < text.length; i++) {
		if (apostrophe(text, i)) continue
		const char = text[i]!
		if (char === closing[closing.length - 1]) {
			closing.pop()
			if (!closing.length) return i + 1
		} else if (quotePairs[char] && quotePairs[char] !== char) {
			closing.push(quotePairs[char])
		}
	}
	return -1
}

/** Mask quotation punctuation without changing offsets into the original message. */
export const maskQuotedText = (text: string): string => {
	let result = ""
	let offset = 0
	for (let i = 0; i < text.length; i++) {
		if (!quotePairs[text[i]!] || apostrophe(text, i)) continue
		const end = quoteEnd(text, i)
		const stop = end < 0 ? text.length : end
		result += text.slice(offset, i) + "\0".repeat(stop - i)
		offset = stop
		i = stop - 1
	}
	return result + text.slice(offset)
}

export const factAssertions = (text: string): string[] =>
	[...maskQuotedText(text).matchAll(/[^，,。！？!?；;\n]+/g)]
		.map(part => text.slice(part.index, part.index + part[0].length).trim()).filter(Boolean)

export const factSentences = (text: string): string[] =>
	[...maskQuotedText(text).matchAll(/[^。！？!?；;\n]+[。！？!?；;]?/g)]
		.map(part => text.slice(part.index, part.index + part[0].length))

export const hasQuotation = (text: string): boolean => /\0|[”」』》〉]/.test(maskQuotedText(text))

const explicitPrefix = /^(?:请)?(?:记住|记着|别忘了|帮我记下|记一下)[：:\s]*/
const titlePreference = /^(我|用户|主人)?\s*(一直|最|很|特别)?\s*(不再喜欢|不喜欢|不爱|讨厌|反感|喜欢|偏爱|喜爱|热爱|爱)(?:看|听|读)?(?:电影|影片|歌曲|小说|书|作品)?\s*[：:]?\s*$/

/** Only an explicit preference with one complete quoted value may use quoted text as evidence. */
export const quotedPreference = (text: string): {value: string; negative: boolean; explicit: boolean; self: boolean; degree?: string} | null => {
	if (typeof text !== "string" || !/[\x22'“‘「『《〈]/.test(text)) return null
	const trimmed = text.trim().replace(/[。！!；;]+$/, "").trimEnd()
	const clause = trimmed.replace(explicitPrefix, "")
	const open = clause.search(/["'“‘「『《〈]/)
	if (open < 0) return null
	const end = quoteEnd(clause, open)
	if (end < 0 || !/^(?:了)?$/.test(clause.slice(end))) return null
	const prefix = titlePreference.exec(clause.slice(0, open).replace(/的(?:那[部本首])?(电影|影片|歌曲|小说|书|作品)是\s*$/, "$1"))
	const value = clause.slice(open + 1, end - 1).normalize("NFC").trim()
	if (!prefix || !/[\p{L}\p{N}]/u.test(value)) return null
	return {value, negative: /^(?:不|讨厌|反感)/.test(prefix[3]), explicit: clause !== trimmed, self: prefix[1] === "我", degree: prefix[2]}
}

export const quotedPreferenceKey = (text: string): string | undefined => {
	const title = quotedPreference(text)
	return title ? JSON.stringify([title.negative, title.value]) : undefined
}

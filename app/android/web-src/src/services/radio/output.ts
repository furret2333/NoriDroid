import {parseMarkerDelta} from "../chat/markers"

export const radioText = (value: string) => {
	const tail = {value: ""}
	const parsed = parseMarkerDelta(value, tail)
	return (parsed.clean + (/^【\s*(?:表情|动作)\s*[:：]/.test(tail.value) ? "" : tail.value)).trim()
}

const prefix = /^\s*(?:[-•*]+\s+|(?:第[一二三四五六七八九十\d]+[章节段]|[一二三四五六七八九十\d]+[.)、．）])\s*[:：·、-]?\s*)/
const headings = /^(?:好[的呀][，,！!]|以下[是为]|节目大纲[：:]?$|节目清单[：:]?$|章节[：:]?$|如果你|希望你)/
export const listTitles = (raw: string, count: number): string[] => {
	const text = radioText(raw).replace(/^```(?:json)?\s*|\s*```$/gi, "").trim()
	let lines: string[] = []
	try {
		const parsed = JSON.parse(text)
		const entries = Array.isArray(parsed) ? parsed : parsed?.chapters ?? parsed?.topics ?? parsed?.titles
		if (Array.isArray(entries)) lines = entries.map(entry => typeof entry === "string" ? entry : entry?.title).filter((entry): entry is string => typeof entry === "string")
	} catch { /* Text lists are also accepted. */ }
	if (!lines.length) {
		const rows = text.replace(/\*\*|^#{1,6}\s*/gm, "").split(/\r?\n/).map(row => row.trim()).filter(Boolean)
		const listed = rows.filter(row => prefix.test(row))
		lines = listed.length ? listed : rows
	}
	const candidates = lines.map(row => radioText(row).replace(prefix, "").replace(/^《(.+?)》(?:\s*[:：—-].*)?$/, "$1").trim())
	return [...new Set(candidates.filter(row => row && row.length <= 100 && !headings.test(row) && !/[：:]$/.test(row)))].slice(0, count)
}
export const chapterTitles = (text: string, count: number) => {
	const titles = listTitles(text, count)
	const defaults = ["开场", "走进现场", "换个角度", "另一个故事", "回到此刻", "尾声"]
	return Array.from({length: count}, (_, index) => titles[index] || (index === count - 1 ? "尾声" : defaults[index]))
}

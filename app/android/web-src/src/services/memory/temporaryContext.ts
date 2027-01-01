import type {MemoryItem, MemoryStoreData, MemorySummary} from "./core"
import {factualClauseSpans, textFingerprint, type EvidenceMessage} from "./evidence"
import {eventExpiry, temporaryIntent} from "./events"
import {factSentences, maskQuotedText} from "./factText"

interface Signal {
	at: number
	until: number
	implicit?: true
	key: string
	negative: boolean
	source?: string
	start: number
}

/** Only fingerprints and source positions are needed after the chat prefix is trimmed. */
export interface TemporaryEvidence extends Signal {sentence: string}

export const readTemporaryEvidence = (raw: unknown): {temporary?: TemporaryEvidence[]} => {
	if (!Array.isArray(raw)) return {}
	const valid = raw.filter(s => s && typeof s.sentence === "string" && typeof s.key === "string" &&
		typeof s.negative === "boolean" && Number.isFinite(s.at) && Number.isFinite(s.until) &&
		Number.isInteger(s.start) && (!s.source || typeof s.source === "string") &&
		(s.implicit === undefined || s.implicit === true))
	return valid.length ? {temporary: valid} : {}
}

const signal = (text: string, at = 0, offset?: number, source?: string, start = 0): Signal | undefined => {
	const intent = temporaryIntent(text)
	if (!intent) return
	return {at, until: eventExpiry(intent.period, at, offset), key: intent.key && textFingerprint(intent.key),
		negative: intent.negative, source, start, ...(intent.implicit ? {implicit: true} : {})}
}

const statements = (message: EvidenceMessage) => {
	if (message.role !== "user" || message.origin === "touch" || !/今天|今晚|这周|本周|最近|这两天|这几天|暂时|想|愿意|打算|决定/.test(message.content)) return []
	return factualClauseSpans(message.content, true).flatMap(span => {
		let text = span.text
		// A subjectless follow-up can settle the same activity in a conversation, without creating a stored fact.
		const before = message.content.slice(0, span.start)
		if (/^(?:还是|又)(?:不太想|不想|想|愿意|不愿意|打算|不打算)/.test(text) &&
			/^(?:(?:算了|我?改(?:变)?主意了|我?反悔了|我?想了想|不过|现在|其实)[，,\s]*)?$/.test(before)) text = "我" + text
		else if (/^我决定去(?:看|听|吃|喝|玩|参加|逛|买).+了$/.test(text)) text = text.replace(/^我决定去/, "我现在想")
		else if (/^(?:我)?(?:不太想|不想|想|不愿意|愿意|不打算|打算)/.test(text) &&
			(/^(?:算了|我?改(?:变)?主意了|我?反悔了|我?想了想|现在)[，,\s]*$/.test(before) || /^我(?:不太想|不想|想|不愿意|愿意|不打算|打算).+了$/.test(text))) {
			text = "我现在" + text.replace(/^我/, "")
		}
		const value = signal(text, message.ts, message.utcOffsetMinutes, message.id, span.start)
		return value ? [{...span, value}] : []
	})
}

const sentenceKey = (text: string) => textFingerprint(text.trim().replace(/[。！？!?；;]+$/, ""))

/** Split coordinated, explicitly attributed facts without splitting the punctuation of a quoted title. */
const separateSummaryFacts = (text: string): string => {
	const masked = maskQuotedText(text)
	return text.replace(/[，,](?=\s*(?:用户|主人|Nori))/g, (char, index) => masked[index] === char ? "。" : char)
}

const claim = (text: string) => text.trim().replace(/[。！？!?；;]+$/, "")
	.replace(/^(?:用户|主人)(?:表示|说|提到|称)?(?:自己|我)?/, "我")
	// Normalize habitual wording and a trailing particle only outside a complete preference.
	.replace(/^我(?:平时|平常|通常|日常|一般|平日里?)?也?(不喜欢|喜欢|偏爱|爱好|喜爱|讨厌|爱吃|爱喝)(.+?)[呀啊啦哦]?$/u, "我$1$2")

export const citeTemporary = (text: string, cited: readonly EvidenceMessage[]): TemporaryEvidence[] => {
	const facts = cited.flatMap(statements)
	if (!facts.length) return []
	const independent = new Set(cited.filter(m => m.role === "user" && m.origin !== "touch")
		.flatMap(m => factualClauseSpans(m.content, true).filter(span =>
			!facts.some(f => f.text === span.text) && /^我/.test(span.text)).map(span => claim(span.text))))
	return factSentences(separateSummaryFacts(text)).flatMap(sentence => {
		const normalized = claim(sentence)
		if (independent.has(normalized)) return []
		const exact = facts.filter(f => claim(f.text) === normalized)
		// A paraphrase without a provable independent source stays subject to the cited deadlines.
		return (exact.length ? exact : facts).map(({value}) => ({...value, sentence: sentenceKey(sentence)}))
	})
}

const fromItem = (item: MemoryItem): Signal | undefined => {
	if (item.sourceKind === "manual") return
	const at = item.sourceTs ?? item.createdAt
	const source = item.sourceMessages?.find(s => s.ts === at)
	const start = Math.max(0, ...source?.ranges?.map(r => r.start) ?? [])
	return signal(item.content, at, source?.utcOffsetMinutes, source?.id, start)
}

// An old record may have only the source interval. Never substitute the date of organization.
const legacySignal = (sentence: string, fromTs?: number, offset?: number) => {
	const text = sentence.trim().replace(/^〔摘要归档：[^〕]*〕/, "").replace(/[。！!；;]+$/, "")
		.replace(/^(?:用户|主人)(?:表示|说|提到|称)?(?:自己|我)?/, "我")
		.replace(/^(今天|今晚|这周|本周|最近|这两天|这几天|暂时)(?:用户|主人|我)?/, "$1我")
	return signal(text, fromTs, offset)
}

type Turn = EvidenceMessage & {error?: boolean; parts?: readonly unknown[]}

const laterThan = (a: Signal, b: Signal): boolean =>
	a.at > b.at || (a.at === b.at && !!a.source && a.source === b.source && a.start > b.start)

/** An undated reversal keeps the absolute end of the most recent applicable explicit window.
 * An explicit "today" remains a one-day exception to a longer window. Never renew a rolling week. */
const deadline = (value: Signal, related: readonly Signal[]): number => {
	if (!value.implicit) return value.until
	let previous: Signal | undefined
	for (const prior of related) {
		if (prior.implicit || prior.until <= value.at || !laterThan(value, prior)) continue
		if (!previous || laterThan(prior, previous) ||
			(!laterThan(previous, prior) && prior.until < previous.until)) previous = prior
	}
	return previous?.until ?? value.until
}

/** Per-request projection. No writes or reinforcement, including for earlier queued selections. */
export const temporaryContext = (store: MemoryStoreData, recent: readonly Turn[],
	blocked: (store: MemoryStoreData, item: MemoryItem) => boolean,
	usable: (store: MemoryStoreData, summary: MemorySummary) => boolean, now = Date.now()) => {
	const signals = new Map<string, Signal[]>()
	// A correction just before the end of a rolling week would otherwise fall back to midnight.
	const earliest = now - 8 * 86400000
	const register = (s: Signal) => {
		if (!s.key || !(s.at > 0 && s.at <= now) || s.at <= earliest) return
		const values = signals.get(s.key) ?? []
		values.push(s)
		signals.set(s.key, values)
	}
	const tombs = new Set(store.tombstones?.map(t => t.id))
	const inactive = new Set<string>()
	const bySource = new Map<string, Signal[]>()
	const itemSignals = new Map<MemoryItem, Signal>()
	for (const item of store.memories) {
		const s = fromItem(item)
		if (!s) continue
		if (item.invalidAt || item.fadedAt || item.deletedAt || tombs.has(item.id) || blocked(store, item)) {
			for (const src of item.sourceMessages ?? []) inactive.add(src.id)
			continue
		}
		register(s)
		itemSignals.set(item, s)
		for (const src of item.sourceMessages ?? []) {
			const value = signal(item.content, src.ts, src.utcOffsetMinutes, src.id, src.ranges?.[0]?.start)
			if (value) bySource.set(src.id, [...bySource.get(src.id) ?? [], value])
		}
	}
	// With extraction off, citations can be the only surviving record after journal trimming.
	for (const entry of store.summaries) {
		const evidence = entry.evidence
		if (!evidence?.temporary?.some(s => s.key && s.at > earliest) || !usable(store, entry)) continue
		for (const s of evidence.temporary) {
			if (s.source && evidence.ids.includes(s.source) && !inactive.has(s.source)) register(s)
		}
	}
	const spans = new Map<Turn, ReturnType<typeof statements>>()
	for (const message of recent) {
		if (message.error || (message.id && inactive.has(message.id))) continue
		const found = statements(message)
		spans.set(message, found)
		for (const {value} of found) register(value)
	}

	const active = (s: Signal) => s.at > 0 && s.at <= now && now < deadline(s, signals.get(s.key) ?? [])
	const opposites = new Map<string, Signal[]>()
	for (const [key, values] of signals) opposites.set(key, values.filter(active))
	// A tie without a provable order suppresses both directions. Within one source use the clause offsets.
	const current = (s: Signal): boolean => active(s) && !opposites.get(s.key)?.some(other =>
		other.negative !== s.negative && !laterThan(s, other))
	const excluded = new Set<MemoryItem>()
	for (const [item, s] of itemSignals) if (!current(s)) excluded.add(item)
	const eligible = (item: MemoryItem) => !excluded.has(item)
	const history = <T extends Turn>(messages: readonly T[], latest?: T): T[] => messages.flatMap(message => {
		if (message === latest || message.role !== "user") return [message]
		const stale = (spans.get(message) ?? statements(message)).filter(({value}) => !current(value) || (message.id && inactive.has(message.id)))
		if (!stale.length) return [message]
		if (message.parts?.length) return []
		const content = factSentences(message.content).flatMap(sentence => {
			if (!stale.some(span => sentence.includes(span.text))) return [sentence]
			// Preserve independently stated facts only. Never join the two sides of a deleted clause.
			return factualClauseSpans(sentence, true).filter(span => !stale.some(s => s.text === span.text) &&
				/^(?:我|今天我|今晚我|这周我|本周我|最近我|这几天我|这两天我|暂时我)/.test(span.text)).map(span => span.text + "。")
		}).join("\n").trim()
		return content ? [{...message, content}] : []
	})
	const staleSource = (evidence?: MemorySummary["evidence"]) => evidence?.ids.some(id =>
		bySource.get(id)?.some(s => !current(s))) ?? false
	const summary = (entry: MemorySummary): MemorySummary | null => {
		const links = entry.evidence?.temporary ?? []
		if (!links.length && staleSource(entry.evidence)) return null
		const removed = new Set(links.filter(s => !current(s)).map(s => s.sentence))
		const matched = new Set<string>()
		const sentences = factSentences(removed.size ? separateSummaryFacts(entry.content) : entry.content)
		const kept = sentences.filter(sentence => {
			const key = sentenceKey(sentence.replace(/^〔摘要归档：[^〕]*〕/, ""))
			if (removed.has(key)) { matched.add(key); return false }
			if (links.some(s => s.sentence === key)) return true
			const legacy = legacySignal(sentence, entry.fromTs, entry.fromUtcOffsetMinutes)
			return !legacy || current(legacy)
		})
		// An excerpt can end mid-sentence. An unresolved citation must not leak via that prefix.
		if (!kept.length || matched.size < removed.size) return null
		if (kept.length === sentences.length) return entry
		const content = kept.join("\n")
		return {...entry, content, tokenCount: Math.max(1, Math.ceil(content.length / 4))}
	}
	const topic = (block: NonNullable<MemoryStoreData["blocks"]>[number]) => {
		if (block.evidence?.temporary?.some(s => !current(s)) || staleSource(block.evidence)) return false
		return [block.topic, ...factSentences(block.summary)].every(text => {
			const value = legacySignal(text, block.fromTs, block.fromUtcOffsetMinutes)
			return !value || current(value)
		})
	}
	return {eligible, history, summary, topic}
}

type RecallReceipt = {id: string; issuedAt: number}
export interface RecallReceipts {retiredThrough: number; entries: RecallReceipt[]}

const LIMIT = 32
const empty: RecallReceipts = {retiredThrough: 0, entries: []}

const bounded = (entries: readonly RecallReceipt[], previousFloor: number): RecallReceipts => {
	const sorted = [...entries].filter(entry => entry.issuedAt > previousFloor)
		.sort((a, b) => b.issuedAt - a.issuedAt || a.id.localeCompare(b.id))
	const retiredThrough = sorted[LIMIT]?.issuedAt ?? previousFloor
	return {retiredThrough, entries: sorted.filter(entry => entry.issuedAt > retiredThrough)}
}

export const readRecallReceipts = (raw?: RecallReceipts): RecallReceipts | undefined => {
	if (!raw || !Array.isArray(raw.entries)) return undefined
	const entries = new Map(raw.entries.filter(entry => entry && typeof entry.id === "string" && entry.id && Number.isFinite(entry.issuedAt))
		.map(entry => [entry.id, entry]))
	return bounded([...entries.values()], Number.isFinite(raw.retiredThrough) ? Math.max(0, raw.retiredThrough) : 0)
}

export const appendRecallReceipt = (state: RecallReceipts | undefined, id: string, issuedAt: number): RecallReceipts | undefined => {
	const previous = state ?? empty
	if (!Number.isFinite(issuedAt) || issuedAt <= previous.retiredThrough || previous.entries.some(entry => entry.id === id)) return undefined
	return bounded([...previous.entries, {id, issuedAt}], previous.retiredThrough)
}

interface RecallStats {accessCount: number; lastAccessedAt: number; recallReceipts?: RecallReceipts}

export const mergeRecallStats = (a: RecallStats, b: RecallStats): RecallStats => {
	const left = a.recallReceipts ?? empty
	const right = b.recallReceipts ?? empty
	const missing = (from: RecallReceipts, against: RecallReceipts) => from.entries.filter(entry =>
		entry.issuedAt > against.retiredThrough && !against.entries.some(other => other.id === entry.id))
	const missingOnLeft = missing(right, left)
	const missingOnRight = missing(left, right)
	return {
		accessCount: Math.max(a.accessCount + missingOnLeft.length, b.accessCount + missingOnRight.length),
		lastAccessedAt: Math.max(a.lastAccessedAt, b.lastAccessedAt),
		recallReceipts: a.recallReceipts || b.recallReceipts
			? bounded([...left.entries, ...missingOnLeft], Math.max(left.retiredThrough, right.retiredThrough)) : undefined,
	}
}

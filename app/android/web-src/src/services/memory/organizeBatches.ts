interface HistoryMessage {
	id?: string
	role?: string
	content?: string
	ts?: number
	utcOffsetMinutes?: number
	origin?: string
	revision?: number
}

export interface OrganizeBatch {
	key: string
	first: string
	count: number
	completed: boolean
	/** Older incomplete entries are deferred. New entries can also checkpoint an active batch. */
	deferred?: boolean
	summaryDone?: boolean
	memoryDone?: boolean
}

const fingerprint = (value: string): string => {
	let first = 2166136261
	let second = 5381
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i)
		first = Math.imul(first ^ code, 16777619)
		second = Math.imul(second, 33) ^ code
	}
	return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`
}

const messageKey = (message: HistoryMessage, legacy = false): string =>
	fingerprint(JSON.stringify([message.id, message.role, message.ts, message.origin, message.content,
		...(!legacy ? [message.utcOffsetMinutes, message.revision ?? 0] : [])]))

/** Identify the exact raw slice. Nothing from the chat body is stored in the progress record. */
export const identifyOrganizeBatch = (messages: readonly HistoryMessage[], legacy = false): Pick<OrganizeBatch, "key" | "first" | "count"> => {
	const keys = messages.map(message => messageKey(message, legacy))
	return {key: (legacy ? "" : "v2:") + fingerprint(keys.join(",")), first: keys[0]!, count: keys.length}
}

export const readOrganizeBatches = (value: unknown): OrganizeBatch[] | undefined => {
	if (!Array.isArray(value)) return undefined
	const batches = value.filter((batch): batch is OrganizeBatch =>
		typeof batch?.key === "string" && typeof batch.first === "string" &&
		Number.isSafeInteger(batch.count) && batch.count > 0 && typeof batch.completed === "boolean")
	return batches.length ? mergeOrganizeBatches(batches) : undefined
}

/** When two windows settle the same slice, a stale failure cannot reopen a completed slice. */
export const mergeOrganizeBatches = (first: readonly OrganizeBatch[] = [], second: readonly OrganizeBatch[] = []): OrganizeBatch[] | undefined => {
	const batches = new Map<string, OrganizeBatch>()
	for (const batch of [...first, ...second]) {
		const previous = batches.get(batch.key)
		if (previous?.completed) continue
		if (!previous || batch.completed) { batches.set(batch.key, batch); continue }
		batches.set(batch.key, {...batch, deferred: previous.deferred !== false || batch.deferred !== false,
			summaryDone: previous.summaryDone === true || batch.summaryDone === true,
			memoryDone: previous.memoryDone === true || batch.memoryDone === true})
	}
	return batches.size ? [...batches.values()] : undefined
}

/** Walk verified slices in the current chat. Only the completed prefix before the first gap can be trimmed. */
export const scanOrganizeBatches = (messages: readonly HistoryMessage[], start: number, end: number,
	batches: readonly OrganizeBatch[] = []) => {
	const byFirst = new Map<string, OrganizeBatch[]>()
	for (const batch of batches) {
		const group = byFirst.get(batch.first) ?? []
		group.push(batch)
		byFirst.set(batch.first, group)
	}
	let next = start
	let completedEnd = start
	let active: OrganizeBatch | undefined
	const deferred: (OrganizeBatch & {start: number})[] = []
	while (next < end && batches.length) {
		const first = messages[next]!
		const key = messageKey(first)
		const legacyKey = messageKey(first, true)
		const candidates = [...(byFirst.get(key) ?? []), ...(key === legacyKey ? [] : byFirst.get(legacyKey) ?? [])]
			.filter(batch => next + batch.count <= end)
			.sort((a, b) => Number(b.completed) - Number(a.completed) || b.count - a.count)
		const batch = candidates.find(candidate => {
			const slice = messages.slice(next, next + candidate.count)
			return identifyOrganizeBatch(slice).key === candidate.key ||
				(!candidate.key.startsWith("v2:") && identifyOrganizeBatch(slice, true).key === candidate.key)
		})
		if (!batch) break
		if (!batch.completed && batch.deferred === false) { active = batch; break }
		if (!batch.completed) deferred.push({...batch, start: next})
		next += batch.count
		if (!deferred.length) completedEnd = next
	}
	return {next, completedEnd, deferred, active}
}

/** Shared chat journal. UI instances keep projections; every commit merges against disk under CAS. */
export type ChatContentPart =
	| {type: "text"; text: string}
	| {type: "image_url"; image_url: {url: string}}

export interface ChatMsg {
	role: "user" | "assistant" | "system"
	content: string
	ts: number
	/** Stable across streaming updates, reloads and WebViews. Older records use a deterministic legacy ID. */
	id?: string
	origin?: "input" | "touch"
	/** Offset east of UTC when submitted. Absent on legacy records; never inferred during migration. */
	utcOffsetMinutes?: number
	/** Request-only image data; never persisted. */
	parts?: ChatContentPart[]
	error?: boolean
	replyStatus?: "interrupted" | "stopped"
	placeholder?: boolean
}

let messageSequence = 0
const instanceId = Math.random().toString(36).slice(2)
export const createChatMessage = (role: ChatMsg["role"], content: string, ts = Date.now()): ChatMsg => ({
	role, content, ts, origin: "input",
	id: globalThis.crypto?.randomUUID?.() ?? `${instanceId}:${Date.now().toString(36)}:${++messageSequence}`,
	utcOffsetMinutes: -new Date(ts).getTimezoneOffset(),
})

type ReadResult = {status: "ok" | "missing"; content: string} | {status: "error"; message: string}
interface HistoryStorage {
	read: () => ReadResult
	compareAndWrite: (expected: string, content: string) => {status: "ok" | "conflict" | "error"; reason?: string}
}
interface ChatFile {v?: 1; cutoff: number; msgs: ChatMsg[]; trimmedIds?: string[]}
const legacyId = (m: ChatMsg): string => {
	if (typeof m.ts === "number" && Number.isFinite(m.ts) && m.ts > 0) return `legacy:${m.ts}:${m.role}`
	// Records without a timestamp still need deterministic, distinct identities during migration.
	let hash = 2166136261
	for (const character of m.content) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
	return `legacy:unknown:${m.role}:${(hash >>> 0).toString(36)}`
}
const identityOf = (m: ChatMsg): string => typeof m.id === "string" && m.id ? m.id : legacyId(m)
const isPlaceholder = (m: ChatMsg): boolean => m.role === "system" &&
	(m.placeholder === true || m.content.startsWith("（更早的对话已压缩"))

const filterMessages = (arr: unknown[]): ChatMsg[] => {
	let placeholderKept = false
	return arr.filter((value): value is ChatMsg => {
		if (!value || typeof value !== "object") return false
		const m = value as ChatMsg
		if (typeof m.content !== "string" || m.error || (m.role === "assistant" && m.content.startsWith("⚠ "))) return false
		if (m.role === "system") {
			if (!isPlaceholder(m) || placeholderKept) return false
			placeholderKept = true
			return true
		}
		return m.role === "user" || m.role === "assistant"
	}).map(m => ({...m, id: identityOf(m)}))
}

const parseFile = (raw: string): ChatFile => {
	if (!raw) return {cutoff: 0, msgs: []}
	const data = JSON.parse(raw)
	if (Array.isArray(data)) return {cutoff: 0, msgs: filterMessages(data)}
	if (!data || (data.v !== undefined && data.v !== 1) || !Array.isArray(data.msgs)) {
		throw new Error("聊天记录格式无法识别，已保留原文件")
	}
	return {v: 1, cutoff: Number.isFinite(data.cutoff) ? data.cutoff : 0, msgs: filterMessages(data.msgs),
		trimmedIds: Array.isArray(data.trimmedIds) ? data.trimmedIds.filter((id: unknown) => typeof id === "string") : []}
}

const snapshot = (messages: readonly ChatMsg[]): ChatMsg[] => messages.map(m => {
	const copy = {...m, id: identityOf(m)}
	delete copy.parts
	return copy
})

const wasTrimmed = (m: ChatMsg, cutoff: number, trimmedIds: ReadonlySet<string>): boolean =>
	!isPlaceholder(m) && (trimmedIds.has(identityOf(m)) || (identityOf(m).startsWith("legacy:") && m.ts > 0 && m.ts < cutoff))

const merge = (disk: ChatMsg[], local: ChatMsg[], cutoff: number, trimmedIds: ReadonlySet<string>): ChatMsg[] => {
	const byId = new Map<string, ChatMsg>()
	let placeholderKept = false
	for (const m of [...local.filter(isPlaceholder), ...disk, ...local.filter(m => !isPlaceholder(m))]) {
		if (wasTrimmed(m, cutoff, trimmedIds)) continue
		if (isPlaceholder(m)) {
			if (placeholderKept) continue
			placeholderKept = true
		}
		const id = identityOf(m)
		const previous = byId.get(id)
		// A streaming snapshot can lag a complete disk reply; the same ID keeps its longest content.
		if (!previous || m.content.length > previous.content.length ||
			(m.content === previous.content && m.replyStatus && !previous.replyStatus)) byId.set(id, m)
	}
	return [...byId.values()].sort((a, b) => isPlaceholder(a) ? -1 : isPlaceholder(b) ? 1 : a.ts - b.ts)
}

export const createChatHistory = (storage: HistoryStorage) => {
	let cutoff = 0
	const trimmedIds = new Set<string>()
	let timer: ReturnType<typeof setTimeout> | null = null
	let pending: ChatMsg[] | null = null
	let persistError = ""
	let lastLoaded: ChatMsg[] = []

	const loadChat = (allowCached = true): ChatMsg[] => {
		try {
			const state = storage.read()
			if (state.status === "error") throw new Error(state.message)
			const file = parseFile(state.content)
			cutoff = Math.max(cutoff, file.cutoff)
			for (const id of file.trimmedIds ?? []) trimmedIds.add(id)
			lastLoaded = file.msgs.filter(m => !wasTrimmed(m, cutoff, trimmedIds))
			return snapshot(lastLoaded)
		} catch (e) {
			persistError = e instanceof Error ? e.message : "聊天记录读取失败"
			if (!allowCached) throw e
			return snapshot(lastLoaded)
		}
	}

	const commit = (messages: ChatMsg[], discarded: readonly string[] = []): boolean => {
		try {
			for (let attempt = 0; attempt < 4; attempt++) {
				const state = storage.read()
				if (state.status === "error") throw new Error(state.message)
				const disk = parseFile(state.content)
				cutoff = Math.max(cutoff, disk.cutoff)
				for (const id of disk.trimmedIds ?? []) trimmedIds.add(id)
				const excluded = new Set([...trimmedIds, ...discarded])
				const msgs = merge(disk.msgs, filterMessages(messages), cutoff, excluded)
				const result = storage.compareAndWrite(state.content, JSON.stringify({v: 1, cutoff, msgs, trimmedIds: [...excluded]}))
				if (result.status === "conflict") continue
				if (result.status !== "ok") throw new Error(result.reason || "聊天记录写入失败")
				for (const id of discarded) trimmedIds.add(id)
				lastLoaded = msgs
				persistError = ""
				return true
			}
			throw new Error("聊天记录正在更新，请重试")
		} catch (e) {
			persistError = e instanceof Error ? e.message : "聊天记录写入失败"
			console.error("[chat] journal commit failed")
			return false
		}
	}

	const flushChatPersist = (): boolean => {
		if (timer) { clearTimeout(timer); timer = null }
		if (!pending) return true
		if (commit(pending)) { pending = null; return true }
		timer = setTimeout(() => { timer = null; flushChatPersist() }, 1000)
		return false
	}
	const persistChat = (messages: ChatMsg[]): void => {
		pending = snapshot(messages)
		if (timer) clearTimeout(timer)
		timer = setTimeout(() => { timer = null; flushChatPersist() }, 3000)
	}
	/** Submission is accepted only after disk confirms it. A failed submission is never retried behind the draft. */
	const acceptChatMessage = (message: ChatMsg, visible: readonly ChatMsg[] = []): boolean =>
		commit(snapshot([...(pending ?? []), ...visible, message]))

	return {
		loadChat, persistChat, flushChatPersist, acceptChatMessage,
		discardChatMessages: (ids: readonly string[], visible: ChatMsg[]): boolean =>
			commit(snapshot([...(pending ?? []), ...visible]), ids),
		getChatPersistError: (): string => persistError,
		setChatTrimCutoff: (ts: number, removed: readonly ChatMsg[] = []): void => {
			if (ts > cutoff) cutoff = ts
			for (const m of removed) if (!isPlaceholder(m)) trimmedIds.add(identityOf(m))
		},
		__resetChatCutoffForTest: (): void => { cutoff = 0; trimmedIds.clear() },
	}
}

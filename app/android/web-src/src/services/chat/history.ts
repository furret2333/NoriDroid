/** Shared chat journal. UI instances keep projections; every commit merges against disk under CAS. */
import {quietState, type QuietState} from "./quiet"

import {textFingerprint, trimmedExperienceProofs} from "../memory/evidence"

export type ChatContentPart =
	| {type: "text"; text: string}
	| {type: "image_url"; image_url: {url: string}}

export type ChatMemoryPurpose = "extract" | "goal"
export interface ChatMemoryWork {
	generation: string | null
	pending: ChatMemoryPurpose[]
	lease?: {token: string; expires: number}
}

export interface ChatMsg extends QuietState {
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
	/** 仅供原消息的版本抽屉显示。正文、事实来源和上下文仍只有原回复。 */
	alternatives?: string[]
	/** User edits advance a revision; all chunks of a streaming reply share the original revision. */
	revision?: number
	memoryWork?: ChatMemoryWork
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
interface ChatFile {
	v?: 1
	cutoff: number
	msgs: ChatMsg[]
	trimmedIds?: string[]
	trimmedCount?: number
	trimmedExperiences?: {id: string; proof: string}[]
}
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
	const occurrences = new Map<string, number>()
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
	}).map(m => {
		if (typeof m.id === "string" && m.id) return {...m}
		const id = identityOf(m)
		const count = occurrences.get(id) ?? 0
		occurrences.set(id, count + 1)
		return {...m, id: count ? `${id}:${count}` : id}
	})
}

const parseFile = (raw: string): ChatFile => {
	if (!raw) return {cutoff: 0, msgs: []}
	const data = JSON.parse(raw)
	if (Array.isArray(data)) return {cutoff: 0, msgs: filterMessages(data)}
	if (!data || (data.v !== undefined && data.v !== 1) || !Array.isArray(data.msgs)) {
		throw new Error("聊天记录格式无法识别，已保留原文件")
	}
	return {v: 1, cutoff: Number.isFinite(data.cutoff) ? data.cutoff : 0, msgs: filterMessages(data.msgs),
		trimmedExperiences: Array.isArray(data.trimmedExperiences) ? data.trimmedExperiences
			.filter((item: unknown) => item && typeof item === "object" && "id" in item && typeof item.id === "string" &&
				"proof" in item && typeof item.proof === "string")
			.map(({id, proof}: {id: string; proof: string}) => ({id, proof})) : [],
		trimmedCount: Number.isSafeInteger(data.trimmedCount) && data.trimmedCount > 0 ? data.trimmedCount : undefined,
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
	for (const m of [...disk, ...local]) {
		if (wasTrimmed(m, cutoff, trimmedIds)) continue
		if (isPlaceholder(m)) {
			if (placeholderKept) continue
			placeholderKept = true
		}
		const id = identityOf(m)
		const previous = byId.get(id)
		const version = m.revision ?? 0
		const previousVersion = previous?.revision ?? 0
		// Within an assistant revision only, a streaming snapshot can lag the complete reply.
		if (!previous || version > previousVersion || (version === previousVersion && m.role === "assistant" &&
			(m.content.length > previous.content.length ||
				(m.content === previous.content && m.replyStatus && !previous.replyStatus)))) byId.set(id, m)
	}
	return [...byId.values()].sort((a, b) => isPlaceholder(a) ? -1 : isPlaceholder(b) ? 1 : a.ts - b.ts)
}

export const sameMessageSource = (a: ChatMsg, b: ChatMsg): boolean =>
	identityOf(a) === identityOf(b) && a.role === b.role && a.ts === b.ts && a.utcOffsetMinutes === b.utcOffsetMinutes &&
	a.origin === b.origin && a.content === b.content && (a.revision ?? 0) === (b.revision ?? 0)

/** 作者和内容版本均需一致。备用措辞不会改变原句版本。 */
export const sourceVersion = (message: ChatMsg) => textFingerprint(JSON.stringify([
	message.id, message.role, message.ts, message.revision ?? 0, message.content,
]))

export const createChatHistory = (storage: HistoryStorage) => {
	let cutoff = 0
	const trimmedIds = new Set<string>()
	let trimmedCount = 0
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
			trimmedCount = Math.max(trimmedCount, file.trimmedCount ?? 0)
			for (const id of file.trimmedIds ?? []) trimmedIds.add(id)
			lastLoaded = file.msgs.filter(m => !wasTrimmed(m, cutoff, trimmedIds))
			return snapshot(lastLoaded)
		} catch (e) {
			persistError = e instanceof Error ? e.message : "聊天记录读取失败"
			if (!allowCached) throw e
			return snapshot(lastLoaded)
		}
	}

	interface TrimRequest {
		prefix: readonly ChatMsg[]
		previousCount: number
		buffer: (messages: readonly ChatMsg[]) => boolean
	}
	const commit = (messages: ChatMsg[], discarded: readonly string[] = [], trim?: TrimRequest,
		update?: (messages: ChatMsg[]) => boolean): boolean => {
		try {
			for (let attempt = 0; attempt < 4; attempt++) {
				const state = storage.read()
				if (state.status === "error") throw new Error(state.message)
				const disk = parseFile(state.content)
				cutoff = Math.max(cutoff, disk.cutoff)
				for (const id of disk.trimmedIds ?? []) trimmedIds.add(id)
				trimmedCount = Math.max(trimmedCount, disk.trimmedCount ?? 0)
				const excluded = new Set([...trimmedIds, ...discarded])
				const trimmedExperiences = (disk.trimmedExperiences ?? []).filter(item => !discarded.includes(item.id))
				let msgs = merge(disk.msgs, filterMessages(messages), cutoff, excluded)
				let nextTrimmedCount = trimmedCount
				if (update && !update(msgs)) return false
				if (trim) {
					const prefix = msgs.slice(0, trim.prefix.length)
					if (trimmedCount > trim.previousCount || prefix.length !== trim.prefix.length ||
						prefix.some((message, index) => !sameMessageSource(message, trim.prefix[index]!))) return false
					if (prefix.some(message => message.memoryWork?.pending?.length) || !trim.buffer(prefix)) return false
					trimmedExperiences.push(...prefix.flatMap(trimmedExperienceProofs))
					for (const message of prefix) if (!isPlaceholder(message)) excluded.add(identityOf(message))
					msgs = msgs.slice(prefix.length)
					msgs.unshift({...createChatMessage("system", "（更早的对话已压缩为历史总结，可在设置→记忆系统查看）"),
						placeholder: true, ...quietState(prefix)})
					nextTrimmedCount = trim.previousCount + prefix.length
				}
				const result = storage.compareAndWrite(state.content, JSON.stringify({
					v: 1, cutoff, msgs, trimmedIds: [...excluded], trimmedCount: nextTrimmedCount,
					trimmedExperiences: trimmedExperiences.length ? trimmedExperiences : undefined,
				}))
				if (result.status === "conflict") continue
				if (result.status !== "ok") throw new Error(result.reason || "聊天记录写入失败")
				for (const id of excluded) trimmedIds.add(id)
				trimmedCount = nextTrimmedCount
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
		appendReplyAlternative: (source: ChatMsg, text: string): boolean =>
			!!text.trim() && source.role === "assistant" && commit([], [], undefined, messages => {
				const message = messages.find(m => sameMessageSource(m, source))
				if (!message || message.replyStatus) return false
				const previous = Array.isArray(message.alternatives) ? message.alternatives : []
				message.alternatives = [...new Set([...previous, text.trim()])].slice(-5)
				return true
			}),
		discardChatMessages: (ids: readonly string[], visible: ChatMsg[]): boolean =>
			commit(snapshot([...(pending ?? []), ...visible]), ids),
		getChatPersistError: (): string => persistError,
		updateChatMemoryWork: (source: ChatMsg, update: (work: ChatMemoryWork) => ChatMemoryWork | undefined): boolean =>
			commit([], [], undefined, messages => {
				const index = messages.findIndex(message => sameMessageSource(message, source))
				const message = messages[index]
				if (!message?.memoryWork) return false
				const work = update(message.memoryWork)
				if (!work) return false
				messages[index] = {...message, memoryWork: work}
				return true
			}),
		readTrimmedExperienceProofs: (): ReadonlySet<string> => {
			try {
				const state = storage.read()
				if (state.status !== "error") {
					const file = parseFile(state.content)
					const ids = new Set(file.trimmedIds)
					for (const message of file.msgs) ids.delete(identityOf(message))
					return new Set(file.trimmedExperiences?.filter(item => ids.has(item.id)).map(item => item.proof))
				}
			} catch { /* Never use stale evidence on an unreadable journal. */ }
			return new Set()
		},
		readChatTrimmedCount: (): number => {
			try {
				const state = storage.read()
				if (state.status !== "error") trimmedCount = Math.max(trimmedCount, parseFile(state.content).trimmedCount ?? 0)
			} catch { /* Retain known progress on a failed read. */ }
			return trimmedCount
		},
		trimChatPrefix: (prefix: readonly ChatMsg[], previousCount: number, buffer: TrimRequest["buffer"]): boolean =>
			!!prefix.length && commit(snapshot(pending ?? []), [], {prefix, previousCount, buffer}),
		setChatTrimCutoff: (ts: number, removed: readonly ChatMsg[] = []): void => {
			if (ts > cutoff) cutoff = ts
			for (const m of removed) if (!isPlaceholder(m)) trimmedIds.add(identityOf(m))
		},
		__resetChatCutoffForTest: (): void => { cutoff = 0; trimmedIds.clear(); trimmedCount = 0 },
	}
}

export {parseFile as parseJournal}

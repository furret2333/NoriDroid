import {parseMemorySnapshot, pruneBlockRefs} from "../memory"
import {EMPTY_MEMORY_STORE, MEMORY_SCHEMA_VERSION, isActiveMemory, memoryContentKeys, mergeStores, selfFact,
	type MemoryStoreData, type MemoryItem, type MemorySummary, type MemoryContentAction, type SummaryEvidence} from "../memory/core"
import {deletedAction, memoryBlocked, summaryFactKeys, summaryUsable} from "../memory/lifecycle"
import type {FactSource} from "../memory/evidence"

function valid(ok: unknown): asserts ok {
	if (!ok) throw Error("记忆版本、来源或删除记录不完整，已保留本机资料")
}
const id = (v: unknown) => typeof v === "string" && !!v.trim()
const ids = (v: unknown) => Array.isArray(v) && v.every(id)
const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER
function sources(list?: FactSource[]) {
	if (list === undefined) return
	valid(Array.isArray(list))
	for (const source of list) {
		valid(id(source?.id) && (source.textVersion === undefined || typeof source.textVersion === "string"))
		for (const n of [source.revision, source.ts, source.utcOffsetMinutes]) valid(n === undefined || Number.isFinite(n))
		if (source.ranges !== undefined) valid(Array.isArray(source.ranges) && source.ranges.every(r =>
			r && count(r.start) && count(r.end) && r.end > r.start))
	}
}
function evidence(value?: SummaryEvidence) {
	if (value === undefined) return
	valid(ids(value?.ids) && ids(value?.keys))
	if (value.temporary !== undefined) valid(Array.isArray(value.temporary) && value.temporary.every(s =>
		s && typeof s.sentence === "string" && typeof s.key === "string" && typeof s.negative === "boolean" &&
		Number.isFinite(s.at) && Number.isFinite(s.until) && Number.isInteger(s.start) &&
		(s.source === undefined || typeof s.source === "string") && (s.implicit === undefined || s.implicit === true)))
}

// 普通载入允许兼容旧数据。迁移不能因容错解析丢掉某条删除凭证或来源。
function snapshot(raw: string): MemoryStoreData {
	const data: MemoryStoreData = JSON.parse(raw)
	valid(data?.schemaVersion === MEMORY_SCHEMA_VERSION && Array.isArray(data.memories) && Array.isArray(data.summaries))
	for (const n of [data.revision, data.resetAt, data.summarizedMsgCount, data.trimmedMsgCount]) valid(n === undefined || count(n))
	valid(data.resetId === undefined || typeof data.resetId === "string")
	for (const list of [data.clearedIds, data.suppressedSummaryIds]) valid(list === undefined || ids(list))
	for (const list of [data.memories, data.deletedBin, data.summaries, data.meta, data.blocks, data.tombstones, data.contentActions]) {
		if (list === undefined) continue
		valid(Array.isArray(list) && list.every(m => id(m?.id)) && new Set(list.map(m => m.id)).size === list.length)
	}
	for (const t of data.tombstones ?? []) valid(count(t.at))
	for (const a of data.contentActions ?? []) {
		valid(id(a.key) && count(a.at) && ["deleted","purged","restored","authorized"].includes(a.state))
		valid(a.summaryKeys === undefined || ids(a.summaryKeys))
		sources(a.sourceMessages)
	}
	for (const m of [...data.memories, ...(data.deletedBin ?? [])]) {
		valid(id(m.content))
		sources(m.sourceMessages)
		for (const n of [m.invalidAt,m.fadedAt,m.deletedAt,m.lastGoalCareAt,m.lastGoalCareFrom,m.sourceFromTs]) {
			valid(n === undefined || Number.isFinite(n))
		}
		valid(m.supersededBy === undefined || id(m.supersededBy))
		valid(m.fadedReason === undefined || ["expired","lowvalue","manual"].includes(m.fadedReason))
		valid(m.sourceKind === undefined || ["rule","llm","manual"].includes(m.sourceKind))
	}
	for (const s of [...data.summaries, ...(data.meta ?? [])]) {
		valid(typeof s.content === "string" && Number.isFinite(s.createdAt) && count(s.msgCount))
		valid((s.partial === undefined || s.partial === true) && (s.sourceIds === undefined || ids(s.sourceIds)))
		for (const n of [s.updatedAt,s.tokenCount,s.fromTs,s.toTs,s.fromUtcOffsetMinutes,s.toUtcOffsetMinutes]) {
			valid(n === undefined || Number.isFinite(n))
		}
		evidence(s.evidence)
	}
	for (const b of data.blocks ?? []) {
		valid(ids(b.itemIds) && typeof b.topic === "string" && typeof b.summary === "string")
		valid(b.fromUtcOffsetMinutes === undefined || Number.isFinite(b.fromUtcOffsetMinutes))
		evidence(b.evidence)
	}
	const parsed = parseMemorySnapshot(raw)
	valid(parsed)
	return parsed
}

// 只投影可迁移字段。整理任务、调用租约和派生示例不随资料转移。
const sourceList = (list?: FactSource[]) => list?.map(({id, ts, revision, utcOffsetMinutes, textVersion, ranges}) =>
	({id, ts, revision, utcOffsetMinutes, textVersion, ranges}))
const proof = (value?: SummaryEvidence) => value && ({
	ids: value.ids, keys: value.keys, temporary: value.temporary?.map(({at, until, implicit, key, negative, source, start, sentence}) =>
		({at, until, implicit, key, negative, source, start, sentence})),
})
const fact = (m: MemoryItem): MemoryItem => {
	const {id, content, type, importance, confidence, createdAt, updatedAt, lastAccessedAt, accessCount, tags, kw,
		decayDays, retentionBeforePin, invalidAt, goalOutcome, lastGoalCareAt, lastGoalCareFrom, fadedAt, fadedReason,
		deletedAt, sourceTs, sourceFromTs, sourceKind, supersededBy, sourceMessages, recallReceipts} = m
	return {id, content, type, importance, confidence, createdAt, updatedAt, lastAccessedAt, accessCount, tags, kw,
		decayDays, retentionBeforePin, invalidAt, goalOutcome, lastGoalCareAt, lastGoalCareFrom, fadedAt, fadedReason,
		deletedAt, sourceTs, sourceFromTs, sourceKind, supersededBy, sourceMessages: sourceList(sourceMessages),
		recallReceipts: recallReceipts && {retiredThrough: recallReceipts.retiredThrough,
			entries: recallReceipts.entries.map(({id, issuedAt}) => ({id, issuedAt}))}}
}
const summary = ({id, updatedAt, partial, content, createdAt, msgCount, tokenCount, fromTs, toTs,
	fromUtcOffsetMinutes, toUtcOffsetMinutes, sourceIds, evidence}: MemorySummary) => ({
	id, updatedAt, partial, content, createdAt, msgCount, tokenCount, fromTs, toTs,
	fromUtcOffsetMinutes, toUtcOffsetMinutes, sourceIds, evidence: proof(evidence),
})
function projection(data: MemoryStoreData): MemoryStoreData {
	const {schemaVersion, resetAt, resetId, clearedIds, revision, summarizedMsgCount, trimmedMsgCount,
		suppressedSummaryIds, tombstones, memories, summaries, meta, blocks, deletedBin, contentActions} = data
	const archived = {schemaVersion, resetAt, resetId, clearedIds, revision, summarizedMsgCount, trimmedMsgCount,
		suppressedSummaryIds, tombstones, memories: memories.map(fact), deletedBin: deletedBin?.map(fact),
		summaries: summaries.map(summary), meta: meta?.map(summary),
		blocks: blocks?.map(b => ({...b, evidence: proof(b.evidence)})),
		contentActions: contentActions?.map(({id, key, at, state, sourceMessages, summaryKeys}) =>
			({id, key, at, state, sourceMessages: sourceList(sourceMessages), summaryKeys}))}
	// 恢复到空白设备也必须套用备份自身的墓碑及已永久删除的叙事副本范围。
	const guarded = mergeStores(archived, {...EMPTY_MEMORY_STORE, resetAt, resetId})
	const purged = guarded.contentActions?.filter(a => a.state === "purged")
	if (purged?.length || suppressedSummaryIds?.length) {
		const protections = {...EMPTY_MEMORY_STORE, contentActions: purged, suppressedSummaryIds}
		guarded.summaries = guarded.summaries.filter(s => summaryUsable(protections, s))
		guarded.meta = guarded.meta?.filter(s => summaryUsable(protections, s))
		guarded.blocks = guarded.blocks?.filter(b => summaryUsable(protections,
			{id: b.id, content: b.topic + "\n" + b.summary, evidence: b.evidence}))
	}
	return guarded
}
export const memorySnapshot = (raw: string) => JSON.stringify(projection(snapshot(raw)))

function hasHistory(data: MemoryStoreData) {
	return !!(data.resetAt || data.resetId || data.summarizedMsgCount || data.trimmedMsgCount ||
		data.memories.length || data.summaries.length || data.meta?.length || data.blocks?.length ||
		data.clearedIds?.length || data.tombstones?.length || data.deletedBin?.length ||
		data.contentActions?.length || data.suppressedSummaryIds?.length || data.organizeBatches?.length)
}
const owned = (data: MemoryStoreData) => new Set([...(data.clearedIds ?? []), ...(data.suppressedSummaryIds ?? []),
	...data.memories.map(m => m.id), ...data.summaries.map(s => s.id), ...(data.meta ?? []).map(s => s.id),
	...(data.blocks ?? []).map(b => b.id), ...(data.deletedBin ?? []).map(m => m.id),
	...(data.tombstones ?? []).map(t => t.id), ...(data.contentActions ?? []).map(a => a.id)])

// 备份时间可能比本机快。先剔除同一身份和本机已删除的内容，再交给原合并器处理跨表约束。
function additions(current: MemoryStoreData, archive: MemoryStoreData) {
	const taken = owned(current)
	const fresh = ({id}: {id: string}) => !taken.has(id)
	const localFacts = new Set(current.memories.filter(isActiveMemory).map(m => selfFact(m.content)?.key).filter(Boolean))
	const removedSources = new Set(current.contentActions?.filter(deletedAction).flatMap(a => a.sourceMessages?.map(s => s.id) ?? []))
	const blocked = (m: MemoryItem) => m.sourceMessages?.some(s => removedSources.has(s.id)) || memoryBlocked(current, m)
	const permitted = (m: MemoryItem) => fresh(m) && !blocked(m) &&
		(!isActiveMemory(m) || !localFacts.has(selfFact(m.content)?.key))
	const memories = archive.memories.filter(permitted)
	const kept = new Set(memories.map(m => m.id))
	const liveContent = new Set(current.memories.flatMap(m => memoryContentKeys(m.content)))
	const liveFacts = new Set(current.memories.flatMap(m => summaryFactKeys(m.content)))
	const actionAllowed = (a: MemoryContentAction) => {
		if (!fresh(a)) return false
		if (!deletedAction(a)) return kept.has(a.id)
		// 旧设备同文、异 ID 的删除记录不能让本机正在使用的事实在重载后消失。
		return !liveContent.has(a.key) && !a.summaryKeys?.some(key => liveFacts.has(key))
	}
	const contentActions = archive.contentActions?.filter(actionAllowed)
	const deleted = new Set(contentActions?.filter(deletedAction).map(a => a.id))
	const usable = (s: MemorySummary) => fresh(s) && summaryUsable(current, s)
	return {...archive, memories, contentActions,
		tombstones: archive.tombstones?.filter(fresh),
		deletedBin: archive.deletedBin?.filter(m => fresh(m) && deleted.has(m.id) && !blocked(m)),
		clearedIds: archive.clearedIds?.filter(id => !taken.has(id)),
		suppressedSummaryIds: archive.suppressedSummaryIds?.filter(id => !taken.has(id)),
		summaries: archive.summaries.filter(usable), meta: archive.meta?.filter(usable),
		blocks: archive.blocks?.filter(b => fresh(b) && summaryUsable(current,
			{id: b.id, content: b.topic + "\n" + b.summary, evidence: b.evidence})),
		// 两台设备的聊天排序可能不同，不能用备份的游标跳过本机尚未整理的对话。
		summarizedMsgCount: current.summarizedMsgCount, trimmedMsgCount: current.trimmedMsgCount}
}

export function mergeMemory(before: string, incoming: string): string {
	const current = before ? snapshot(before) : {...EMPTY_MEMORY_STORE}
	const backup = projection(snapshot(incoming))
	let result = backup
	if (hasHistory(current)) {
		if ((current.resetAt ?? 0) !== (backup.resetAt ?? 0) || (current.resetId ?? "") !== (backup.resetId ?? "")) {
			throw Error("记忆已清空或恢复过，保留本机版本")
		}
		const extra = additions(current, backup)
		if (!owned(extra).size) return before
		result = mergeStores(current, extra)
	} else if (before && !hasHistory(backup)) return before
	// 原生协调器要求每次提交恰好加一，且撤销也必须有可用版本号。
	valid(count((current.revision ?? 0) + 2) && count((result.resetAt ?? 0) + 1))
	pruneBlockRefs(result)
	return JSON.stringify({...result, revision: (current.revision ?? 0) + 1})
}

// 生成一次后随恢复检查点持久化。重试必须使用同一份数据，避免每次产生不同代际。
export function memoryUndo(before: string, current: string): string {
	const live = snapshot(current)
	const previous = before ? snapshot(before) : EMPTY_MEMORY_STORE
	const resetAt = Math.max(Date.now(), (previous.resetAt ?? 0) + 1, (live.resetAt ?? 0) + 1)
	valid(count(resetAt) && count((live.revision ?? 0) + 1))
	const resetId = globalThis.crypto?.randomUUID?.() ?? "restore-" + resetAt + "-" + Math.random().toString(36).slice(2)
	// 检查点是本机原始快照，撤销保留它的整理进度及其他本机字段。
	const original = before ? JSON.parse(before) : previous
	return JSON.stringify({...original, schemaVersion: MEMORY_SCHEMA_VERSION, resetAt, resetId, revision: (live.revision ?? 0) + 1})
}

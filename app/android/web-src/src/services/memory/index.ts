/**
 * Android 记忆服务: 存储走 NoriChat 文件桥 (memory.json, 与 chat.json 同在公共下载目录)
 */
import {loadChat, readChatTrimmedCount, readTrimmedExperienceProofs, writeFile} from "../chat"
import {commitMemorySnapshot, readMemoryFileState, saveMemoryReplica} from "./storage"
import {contentBlocked, deletedAction, deletedTextUnchanged, filteredSummary, filterDeletedText, memoryBlocked, setContentAction, summaryEvidenceBlocked, summaryFactKeys, summaryUsable, suppressRelatedSummaries, textMentionsMemory} from "./lifecycle"
import {isGenericSummary, needsSummaryRewrite, parseStructuredSummary, summaryRepairRange, validateSummary} from "./summary"
import {messageTimeRange} from "../time"
import {selfQueryFactKey} from "./subjects"
import {buildRecallQuery, preferenceQuestion, recallIntentMatches, type RecallTurn} from "./query"
import {groundAutomaticFact, readFactSources, type EvidenceMessage, type FactRange} from "./evidence"
import {isContextEvent, temporaryPeriod} from "./events"
import {temporaryContext} from "./temporaryContext"
import {quotedPreference} from "./factText"
import {foodCandidates, foodPreference, foodQuestion, legacyFoodReplacements} from "./foodPreferences"
import {allowGoalReminder, buildLlmGoalDonePrompt, goalStatements, resolvedGoalOutcomes, type GoalOutcome} from "./goals"
import {goalPaused, quietRequest, type QuietState} from "../chat/quiet"
import {directRecall, smartCandidates} from "./candidates"
import {decisionVersion, planMemoryDecisions, sameDecisionFact} from "./decisions"
import {appendRecallReceipt, readRecallReceipts} from "./recallReceipts"
import {filterMemoryMessages, type MemoryUsageMessage} from "./usage"
import {archivedExperience, buildChatProfileBlock, deriveProfile} from "./profile"
import {identifyOrganizeBatch, mergeOrganizeBatches, readOrganizeBatches, scanOrganizeBatches} from "./organizeBatches"
import type {RecallMetrics} from "./diag"
export {buildLlmGoalDonePrompt, parseLlmGoalDone, goalHistoryLabel} from "./goals"
import {
	DIAG_PROMPT_MAX,
	DIAG_RAW_MAX,
	diagEnabled,
	injectCount,
	lastInjectRecord,
	recordInject,
	recordOrganize,
	type MemInjectRecord,
	type MemInjectSource,
} from "./diag"
// 记忆诊断日志 (P1): 供界面读写（开关/条数/清空/导出）
export {
	buildDiagJsonl,
	buildInjectJsonl,
	clearDiag,
	clearInjects,
	diagCount,
	diagEnabled,
	injectCount,
	lastDiagRecord,
	lastInjectRecord,
	MAX_DIAG_RECORDS,
	MAX_INJECT_RECORDS,
	recordInject,
	recordOrganize,
	setDiagEnabled,
	type MemDiagRecord,
	type MemInjectRecord,
	type MemInjectSource,
} from "./diag"
import {
	blockIdFor,
	buildLlmExtractPrompt,
	buildLlmMemoryDecisionPrompt,
	buildLlmRelevancePrompt,
	buildMemoryBlock,
	renderSummaryBlock,
	buildSummaryPrompt,
	MEM_SENTINEL,
	buildSummaryRetryPrompt,
	buildSummaryRewritePrompt,
	combineSummaryEvidence,
	genericSummaryTopic,
	readSummaryEvidence,
	capSummaries,
	collapseDuplicateMemories,
	contentSimilarity,
	defaultDecayDays,
	EMPTY_MEMORY_STORE,
	contextEvents,
	extractMemories,
	foldDroppedSummaries,
	isActiveMemory,
	isSameContent,
	isWorthRemembering,
	KW_FALLBACK_LIMIT,
	MAX_SUMMARY_CHARS,
	kwOverlapCount,
	makeMemoryItem,
	makeSummary,
	MEMORY_SCHEMA_VERSION,
	mergeMemories,
	mergeStores,
	memoryContentKey,
	memoryContentKeys,
	memoryActionBlocked,
	reconcileSelfFacts,
	MAX_METAS,
	NEAR_DUP_DICE,
	normalizeContent,
	normalizeForCompare,
	overlapCount,
	parseBlockOutput,
	parseLlmMemories,
	parseLlmMemoryDecision,
	parseLlmRelevanceResult,
	pickExpiredMemories,
	pruneMemories,
	rangeOfSummary,
	recallMemories,
	recallMemoriesByKeywords,
	recallSubjectMatches,
	scoreMemory,
	shouldSkipLlmExtract,
	summariesOverlap,
	summaryIdFor,
	diversifyHits,
	tokenize,
	selfFact,
	type MemoryBlock,
	type MemoryDecision,
	type MemoryItem,
	type MemoryStoreData,
	type MemorySummary,
} from "./core"

// 合并分析工具 (表情+记忆一次调用) 供 App.vue 使用
export {buildLlmAnalyzePrompt, parseLlmAnalyze} from "./core"
// 记忆提取工具 (LLM 版, 供 analyzeAfterReply 使用)
export {buildLlmExtractPrompt, parseLlmMemories} from "./core"
// Mem0 两段式第二段: 入库决策 (提示词/解析/跳过判断), 供调用方与测试使用
export {buildLlmMemoryDecisionPrompt, parseLlmMemoryDecision, shouldSkipLlmExtract} from "./core"
// LLM 相关性召回 (供 recallForQuerySmart 使用)
export {buildLlmRelevancePrompt, parseLlmRelevance} from "./core"
// 规则提取 (诊断/外部直接调用)
export {extractMemories} from "./core"

const FILE = "memory.json"
const FILE_BAK = "memory.json.bak"
/**
 * 迁移前的 v1 快照 (P1)。只在**首次**迁移时写一次 (已存在就不覆盖, 免得把最早的
 * 那份 v1 快照换成"迁移后又被改过"的半成品)。出问题可整体换回 memory.json。
 */
const FILE_V1 = "memory.v1-backup.json"

/** 近端原始消息保留条数 (之前的历史交给摘要) */
const RAW_WINDOW = 20
/** 触发摘要的历史条数阈值 (未摘要消息数达到该值就压缩) */
const SUMMARIZE_THRESHOLD = 25
/** 单次摘要最多处理的消息条数 (防止提示词无限膨胀) */
const MAX_SUMMARIZE_BATCH = 25
/** 历史总结条数上限 (每条≤600 字; 超出后丢最旧的并折进 meta 归档, 防止文件/上下文无限膨胀)。
 *  12 → 24: 12 条只覆盖约 300 条消息 (每天用几天就满), 24 条覆盖约 600 条;
 *  注入侧已改为**字符预算制**, 所以提高归档深度不会增加常态 token 成本。 */
const MAX_SUMMARIES = 24
/**
 * 单次注入上下文的最大记忆条数 (唯一来源)。
 * 召回取数与渲染条数都必须用它 —— 曾出现"取 8 条只渲染 6 条", 多出的两条
 * 从未进过上下文却被强化, 导致价值评分与免过期判定基于虚假数据。
 */
const MEMORY_BLOCK_LIMIT = 6

/**
 * 记忆块条数上限 (P2)。块的 summary 与 summaries[] 同源 (摘要另有 24 条上限 + meta 归档),
 * 所以丢掉的只是"这段条目属于哪个时间段"这一层**组织信息**: 条目本身与叙事脉络都不受影响
 * (条目会落到记忆库的「未归类」桶里, 不会消失)。上限存在的意义是防 memory.json 无界增长
 * (它每次改动都全量重写)。200 块 ≈ 5000 条消息, 正常使用远到不了。
 */
const MAX_BLOCKS = 200

let cache: MemoryStoreData | null = null

/* ---------------- 双实例一致性状态 (主 App / 悬浮窗共享同一 memory.json) ---------------- */
/** 本实例最近一次成功写盘的原文: 落盘时若磁盘内容 ≠ 它, 说明被别的实例改过 */
let lastWrittenRaw: string | null = null
const unreadableFiles = new Set<string>()
const readFile = (name: string): string => {
	const state = readMemoryFileState(name)
	if (state.status === "error") {
		unreadableFiles.add(name)
		lastPersistError = state.message || "旧记忆暂时读不到，已暂停保存；请检查公共目录权限"
		return ""
	}
	unreadableFiles.delete(name)
	return state.content
}
/** 本会话删除过的 id (墓碑): 落盘合并时不再把它们从磁盘旧副本"复活" */
const deletedIds = new Set<string>()
// Keep deletion receipts until an explicit whole-store reset.

/**
 * 登记删除墓碑 (两层):
 * - 会话级 Set: 本实例落盘合并时排除 (快);
 * - store.tombstones: 随 memory.json 持久化 → 另一实例 (悬浮窗/主界面) 合并时同样尊重,
 *   否则"主界面删掉的记忆会被悬浮窗的下一次全量写带回来".
 */
const markDeleted = (items: readonly {id: string}[]): void => {
	if (!items.length) return
	for (const it of items) deletedIds.add(it.id)
	const store = cache
	if (!store) return
	const at = Date.now()
	const list = store.tombstones ?? (store.tombstones = [])
	const seen = new Set(list.map(t => t.id))
	for (const it of items) {
		if (seen.has(it.id)) continue
		seen.add(it.id)
		list.push({id: it.id, at})
	}
}
/**
 * 撤销一条墓碑（2026-09-28，配合「撤销删除」）。
 * 墓碑 = "这个 id 被用户删过, 落盘合并时别再带回来"。但用户点「还原」是**显式反悔**,
 * 墓碑必须一起撤掉 —— 否则还原后的条目会在下一次落盘合并时被自己的墓碑过滤掉,
 * 表现为"还原了但一重启又没了"。
 *
 * ⚠ 光删本地墓碑还不够: 磁盘上那份**还没更新**的副本里墓碑还在, 落盘合并（adoptFromDisk）
 * 取并集时会把它带回来, 于是刚还原的条目又被过滤掉（T32-F 实测踩到, 与当年"作废标记被
 * 合并吃掉"同一类坑）。所以还原过的 id 记进 `restoredIds`, 合并前先从磁盘墓碑里剔掉。
 */
const removeTombstone = (id: string): void => {
	deletedIds.delete(id)
	restoredIds.add(id)
	const store = cache
	if (!store?.tombstones?.length) return
	store.tombstones = store.tombstones.filter(t => t.id !== id)
}
/** 本会话"用户显式还原过"的 id: 落盘合并时压过磁盘上那份过期墓碑 */
const restoredIds = new Set<string>()
/** 本会话"用户永久删除过"的 id: 落盘合并时不许磁盘旧副本把它带回回收站 */
const purgedIds = new Set<string>()
/** 本会话"用户清除了记忆示例": 落盘合并时不许磁盘上那份旧的示例集被带回来 */
let examplesCleared = false
/** 是否跳过落盘前合并 (clearMemory 清空用: 别把要清的东西并回来) */
let skipDiskMerge = false

/** 磁盘版本合并进本地 cache (先剔除本会话已删的墓碑, 再 id 并集 + 游标取 max) */
const adoptFromDisk = (disk: MemoryStoreData): void => {
	if (!cache) return
	// 本会话显式还原 / 永久删除过的 id: 磁盘上那份**还没更新**的副本不能赢 ——
	// 否则还原后又被过期墓碑过滤掉、永久删除后又被过期回收站带回来 (T32-F/G 实测)
	if (examplesCleared) {
		disk = {
			...disk,
			exampleSet: examplesCleared ? undefined : disk.exampleSet,
		}
	}
	// 原地合并 (保持 cache 对象身份不变): 召回强化/摘要/入库决策等异步流程常跨 await
	// 持有 store 引用 —— 整体重赋值 cache 会让唤醒后的写入落在"孤儿对象"上,
	// 改动静默丢失; 游标推进丢失还会引发对同一区间的重复摘要
	const merged = mergeStores(disk, cache)
	cache.resetAt = merged.resetAt
	cache.resetId = merged.resetId
	cache.clearedIds = merged.clearedIds
	cache.revision = merged.revision
	cache.organizeRetry = merged.organizeRetry
	cache.organizeBatches = merged.organizeBatches
	cache.contentActions = merged.contentActions
	cache.suppressedSummaryIds = merged.suppressedSummaryIds
	cache.memories = merged.memories
	cache.summaries = merged.summaries
	cache.summarizedMsgCount = merged.summarizedMsgCount
	cache.trimmedMsgCount = merged.trimmedMsgCount
	cache.tombstones = merged.tombstones
	// meta 必须一起收: 原来漏了这一行 ⇒ 磁盘上另一实例折叠出的归档 meta 被本地 cache 覆盖掉,
	// 表现为"更久远的脉络偶尔整段消失"(谁最后落盘谁说了算)。blocks 同理 (P1 新增)。
	cache.meta = merged.meta
	cache.blocks = merged.blocks
	cache.deletedBin = merged.deletedBin
	cache.exampleSet = merged.exampleSet
	cache.schemaVersion = merged.schemaVersion
}

const generationOf = (store: MemoryStoreData): string => `${store.resetAt ?? 0}:${store.resetId ?? ""}`
export const currentMemoryGeneration = (): string | null => {
	const store = syncMemoryFromDisk()
	return unreadableFiles.has(FILE) ? null : generationOf(store)
}
const syncMemoryFromDisk = (): MemoryStoreData => {
	const store = load()
	const raw = readFile(FILE)
	const disk = raw !== lastWrittenRaw ? tryParse(raw) : null
	if (disk) adoptFromDisk(disk)
	else if (!raw && !unreadableFiles.has(FILE) && unreadableFiles.has(FILE_BAK)) {
		const backup = tryParse(readFile(FILE_BAK))
		if (backup) adoptFromDisk(backup)
	}
	return store
}

/**
 * 整表清理"同段重复"摘要 (历史遗留数据): 按区间重叠两两判定, 保留**较新**的那条。
 * 载入/裁剪时调用, 让用户已有的重复摘要自动收敛 (无需手工清理)。
 *
 * "较新"用**数组顺序**判定, 不用 createdAt: 双实例在同一毫秒内各写一条时
 * createdAt 完全相同, 排序会退化并可能保留较旧的那条 (实测踩到过)。
 * 摘要是按时间追加的, 且落盘合并 (mergeStores) 保持该顺序, 所以"靠后的即较新"。
 * @returns 是否发生了合并
 */
const dropOverlappingSummaries = (store: MemoryStoreData): boolean => {
	const list = store.summaries
	if (list.length < 2) return false
	// A late partial result must not displace a full summary published by the other window.
	const candidates = [...list.filter(s => s.partial), ...list.filter(s => !s.partial)]
	const keptRev: MemorySummary[] = []
	for (let i = candidates.length - 1; i >= 0; i -= 1) {
		const s = candidates[i]
		const r = rangeOfSummary(s.id)
		if (r && keptRev.some(k => {
			const kr = rangeOfSummary(k.id)
			return !!kr && summariesOverlap(kr, r)
		})) continue
		keptRev.push(s)
	}
	if (keptRev.length === list.length) return false
	const kept = new Set(keptRev)
	store.summaries = list.filter(summary => kept.has(summary))
	console.log(`[mem] 同段重复摘要已收敛: ${list.length} → ${keptRev.length} 条`)
	return true
}

/**
 * 清掉与新区间重叠的旧摘要 (双实例游标错位导致的"同一段被总结两遍")。
 *
 * 只在 overlaps 判定命中时动手; 正常的相邻批次零重叠, 不会被误删。
 * 被替换掉的旧摘要**不登记墓碑** —— 它是被同段的新摘要取代, 不是用户删除;
 * 登记墓碑反而会让另一实例的副本被无谓挡掉。
 */
const replaceOverlappingSummary = (store: MemoryStoreData, newId: string): void => {
	const next = rangeOfSummary(newId)
	if (!next) {
		store.summaries = store.summaries.filter(summary => summary.id !== newId)
		return
	}
	// 顺便清掉历史遗留的同段重复 (用户已有的数据也一并收敛)
	const merged = dropOverlappingSummaries(store)
	const kept = store.summaries.filter(s => {
		const r = rangeOfSummary(s.id)
		return s.id !== newId && (!r || !summariesOverlap(r, next))
	})
	const removed = store.summaries.length - kept.length
	store.summaries = kept
	if (removed) {
		console.log(`[mem] 同段摘要已被新摘要替换: 合并掉 ${removed} 条${merged ? " (含历史重复)" : ""}`)
	}
}

/**
 * 摘要封顶 (返回被裁掉的条数); 被裁的**折叠进 meta 归档**并登记墓碑, 防落盘合并时复活。
 *  注意: 被裁的摘要不是直接丢弃 —— 折成一条归档 meta (区间指纹 id), 让久远脉络保留下来。 */
const trimSummariesToMax = (): number => {
	if (!cache) return 0
	// 先清掉历史遗留的"同段重复" (旧版本双实例错位产生的), 再谈封顶
	const mergedDup = dropOverlappingSummaries(cache)
	if (cache.summaries.length <= MAX_SUMMARIES) return mergedDup ? 1 : 0
	const kept = capSummaries(cache.summaries, MAX_SUMMARIES)
	const dropped = cache.summaries.filter(s => !kept.some(k => k.id === s.id))
	markDeleted(dropped)
	// 折叠归档 (同步、确定性, 不调 LLM): 失败/空则不产出, 不影响裁剪本身
	try {
		const meta = foldDroppedSummaries(dropped)
		if (meta) {
			const metas = cache.meta ?? (cache.meta = [])
			if (!metas.some(m => m.id === meta.id)) metas.push(meta)
			if (metas.length > MAX_METAS) {
				metas.sort((x, y) => y.createdAt - x.createdAt)   // 新的在前
				const evicted = metas.slice(MAX_METAS)
				markDeleted(evicted)   // 归档也登记墓碑, 防另一实例旧副本带回来
				cache.meta = metas.slice(0, MAX_METAS)
			}
		}
	} catch (e) {
		console.error("[mem] fold summaries failed", e)
	}
	cache.summaries = kept
	return dropped.length
}

/**
 * 记忆块封顶 (P2): 超出 MAX_BLOCKS 时丢**最旧**的块记录 (块按区间正序, 前面即最旧)。
 * 只丢块记录 —— 条目与摘要一个字不动 (见 MAX_BLOCKS 注释)。
 */
const trimBlocksToMax = (): number => {
	if (!cache) return 0
	const list = cache.blocks
	if (!list || list.length <= MAX_BLOCKS) return 0
	const dropped = list.length - MAX_BLOCKS
	cache.blocks = list.slice(dropped)
	console.log(`[mem] 记忆块超出上限 ${MAX_BLOCKS}: 丢弃最旧 ${dropped} 个块 (条目与摘要不受影响)`)
	return dropped
}

/** 解析存储 JSON; 结构非法返回 null */
const tryParse = (raw: string): MemoryStoreData | null => {
	if (!raw) return null
	try {
		const parsed = JSON.parse(raw) as Partial<MemoryStoreData>
		if (!parsed || typeof parsed !== "object") return null
		if (!Array.isArray(parsed.memories) && !Array.isArray(parsed.summaries)) return null
		// 删除墓碑 (旧数据没有该字段 → 空数组)
		const tombstones = Array.isArray(parsed.tombstones)
			? parsed.tombstones.filter(t => t && typeof t.id === "string" && t.id)
				.map(t => ({id: String(t.id), at: Number(t.at) || 0}))
			: []
		const validItems = (input: unknown): MemoryItem[] => !Array.isArray(input) ? [] : input
			.filter(m => m && typeof m.id === "string" && m.id && typeof m.content === "string" && m.content.trim())
			.map(m => ({...m,
				type: ["core", "fact", "preference", "project", "event", "relationship"].includes(m.type) ? m.type : "fact",
				importance: Number.isFinite(m.importance) ? Math.min(1, Math.max(0, m.importance)) : 0.5,
				confidence: Number.isFinite(m.confidence) ? Math.min(1, Math.max(0, m.confidence)) : 0.5,
				createdAt: Number.isFinite(m.createdAt) ? m.createdAt : 0,
				updatedAt: Number.isFinite(m.updatedAt) ? m.updatedAt : 0,
				lastAccessedAt: Number.isFinite(m.lastAccessedAt) ? m.lastAccessedAt : 0,
				accessCount: Number.isFinite(m.accessCount) ? Math.max(0, m.accessCount) : 0,
				recallReceipts: readRecallReceipts(m.recallReceipts),
				tags: Array.isArray(m.tags) ? m.tags.filter((t: unknown) => typeof t === "string") : [],
				kw: Array.isArray(m.kw) ? m.kw.filter((t: unknown) => typeof t === "string") : undefined,
				sourceTs: Number.isFinite(m.sourceTs) ? m.sourceTs : undefined,
				sourceMessages: readFactSources(m.sourceMessages),
				invalidAt: Number.isFinite(m.invalidAt) ? m.invalidAt : undefined,
				goalOutcome: m.invalidAt && (m.goalOutcome === "completed" || m.goalOutcome === "abandoned") ? m.goalOutcome : undefined,
				fadedAt: Number.isFinite(m.fadedAt) ? m.fadedAt : undefined,
				decayDays: m.decayDays === null ? null : Number.isFinite(m.decayDays) && m.decayDays >= 0 ? m.decayDays : defaultDecayDays(m.type),
				retentionBeforePin: m.retentionBeforePin === null ? null : Number.isFinite(m.retentionBeforePin) && m.retentionBeforePin >= 0 ? m.retentionBeforePin : undefined,
			}))
		const bin = validItems(parsed.deletedBin)
		const actions = Array.isArray(parsed.contentActions) ? parsed.contentActions
			.filter(x => x && typeof x.id === "string" && typeof x.key === "string" && Number.isFinite(x.at) && ["deleted", "purged", "restored", "authorized"].includes(x.state))
			.map(x => ({...x, summaryKeys: Array.isArray(x.summaryKeys) ? x.summaryKeys.filter(k => typeof k === "string") : [],
				sourceMessages: readFactSources(x.sourceMessages) ?? []})) : []
		for (const m of bin) if (!actions.some(x => x.id === m.id)) {
			actions.push({id: m.id, key: memoryContentKey(m.content), at: m.deletedAt ?? 0, state: "deleted", summaryKeys: summaryFactKeys(m.content), sourceMessages: m.sourceMessages ?? []})
		}
		for (const op of actions) {
			const m = bin.find(m => m.id === op.id)
			if (m) op.summaryKeys = [...new Set([...op.summaryKeys, ...summaryFactKeys(m.content)])]
		}
		return {
			resetAt: Number(parsed.resetAt) || 0,
			resetId: typeof parsed.resetId === "string" ? parsed.resetId : "",
			clearedIds: Array.isArray(parsed.clearedIds) ? parsed.clearedIds.filter(x => typeof x === "string" && x) : [],
			revision: Math.max(0, Number(parsed.revision) || 0),
			organizeRetry: parsed.organizeRetry && typeof parsed.organizeRetry.id === "string" && Number.isFinite(parsed.organizeRetry.at) && Number.isFinite(parsed.organizeRetry.attempts) ? parsed.organizeRetry : undefined,
			organizeBatches: readOrganizeBatches(parsed.organizeBatches),
			contentActions: actions,
			suppressedSummaryIds: Array.isArray(parsed.suppressedSummaryIds) ? parsed.suppressedSummaryIds.filter(x => typeof x === "string") : [],
			// 坏元素防御: 单个 null/缺 content 的元素曾让 tokenize 在召回时整表抛错
			memories: reconcileSelfFacts(validItems(parsed.memories)).filter(m => !memoryActionBlocked(actions, m)),
			summaries: Array.isArray(parsed.summaries) ? parsed.summaries.filter(s => !!s && typeof s.id === "string" && typeof s.content === "string" && Number.isFinite(s.createdAt) && Number.isFinite(s.msgCount)).map(s => ({...s, evidence: readSummaryEvidence(s.evidence)})) : [],
			summarizedMsgCount: typeof parsed.summarizedMsgCount === "number" ? parsed.summarizedMsgCount : 0,
			trimmedMsgCount: typeof parsed.trimmedMsgCount === "number" ? parsed.trimmedMsgCount : 0,
			tombstones,
			// 折叠归档: 旧数据没有该字段 → 空数组; 同样做形状校验 (坏元素会污染注入块)
			meta: Array.isArray(parsed.meta)
				? parsed.meta.filter(m => !!m && typeof m === "object"
					&& typeof m.id === "string" && m.id
					&& typeof m.content === "string" && m.content && Number.isFinite(m.createdAt)).map(m => ({...m, evidence: readSummaryEvidence(m.evidence)}))
				: [],
			// 记忆块 (P1): 旧数据没有该字段 → 空数组; 坏元素必须过滤, 否则块视图/注入会抛错
			blocks: Array.isArray(parsed.blocks)
				? parsed.blocks.filter(b => !!b && typeof b === "object"
					&& typeof b.id === "string" && b.id)
					.map(b => ({
						id: String(b.id),
						fromTs: Number(b.fromTs) || 0,
						fromUtcOffsetMinutes: b.fromUtcOffsetMinutes,
						toTs: Number(b.toTs) || 0,
						msgCount: Number(b.msgCount) || 0,
						topic: typeof b.topic === "string" ? b.topic : "",
						summary: typeof b.summary === "string" ? b.summary : "",
						evidence: readSummaryEvidence(b.evidence),
						createdAt: Number(b.createdAt) || 0,
						itemIds: Array.isArray(b.itemIds)
							? b.itemIds.filter(x => typeof x === "string" && x)
							: [],
					}))
				: [],
			// 回收站 (2026-09-28): 手删的条目连内容一起留着, 才能还原。旧数据没有该字段 → 空数组
			deletedBin: bin.filter(m => !actions.some(x => x.id === m.id && x.state !== "deleted")),
			// 示例集 (整理优化): 形状不对就当没有
			exampleSet: (() => {
				const e = parsed.exampleSet as MemoryExamples | undefined
				if (!e || typeof e !== "object" || typeof e.builtAt !== "number") return undefined
				return {
					policyVersion: e.policyVersion,
					builtAt: e.builtAt,
					basedOn: Number(e.basedOn) || 0,
					pos: Array.isArray(e.pos) ? e.pos.filter(x => typeof x === "string" && x) : [],
					neg: e.policyVersion === 2 && Array.isArray(e.neg) ? e.neg.filter(x => typeof x === "string" && x) : [],
				}
			})(),
			schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1,
		}
	} catch {
		return null
	}
}

/** 载入后按"本会话删除过的 id"过滤: 删除走 400ms 防抖落盘, 删除后立即重载会读到
 *  磁盘旧副本 —— 不过滤的话刚删的记忆会复活, 且此后 diskRaw === lastWrittenRaw
 *  使落盘合并被跳过, 删除被静默回滚 */
const applySessionTombstones = (store: MemoryStoreData): MemoryStoreData => {
	if (!deletedIds.size) return store
	const restored = new Set((store.contentActions ?? []).filter(x => x.state === "restored").map(x => x.id))
	const blocked = new Set([...deletedIds].filter(id => !restored.has(id)))
	return {
		...store,
		memories: store.memories.filter(m => !blocked.has(m.id)),
		summaries: store.summaries.filter(s => !blocked.has(s.id)),
	}
}

/**
 * 存量重复长期记忆收敛 (历史遗留数据): 把**归一化后完全相同**的条目合并成一条。
 *
 * 存在的理由: 摘要有 dropOverlappingSummaries 自动收敛, 长期记忆一直没有 —— 早期版本
 * (判重只靠字符串包含 + AI 判重被成本闸挡住) 写下的重复会一直躺在记忆页里。
 *
 * 判据刻意比写入合并更严 (只认完全相同, 不做包含判定) —— 它在每次载入自动、无预览地跑,
 * 而"包含"会把短记忆并进任何提到它的长记忆 (实测 `isSameContent("猫","我家养了一只猫")=true`)。
 * 详见 core.ts 里 collapseDuplicateMemories 的注释。
 *
 * 与摘要收敛同样**只删不复活**: 被合并掉的 id 登记墓碑, 否则另一实例 (悬浮窗) 的旧
 * cache 落盘时会把它们带回来。返回是否发生了变化 (调用方据此作废"跳写"标记并落盘)。
 */
const collapseMemories = (store: MemoryStoreData): boolean => {
	const {removed, dropped} = collapseDuplicateMemories(store)
	if (!removed) return false
	markDeleted(dropped)
	console.log(`[mem] 存量重复记忆已收敛: 合并掉 ${removed} 条`)
	return true
}

/**
 * 载入时的**存量改口收敛** (2026-09-27 加): 库里已经同时躺着"说法"和"反过来的说法"时,
 * 把**更早的那条作废** (可还原), 让历史存量也自动清干净 —— 否则新判据只对"新写入"生效,
 * 用户库里那条「我想养猫」+「我不想养猫了」会永远并列 (实机反馈就是这个状态)。
 *
 * 为什么敢在载入时自动跑: 判据本身很紧 (方向相反 + 宾语**完全相等** + 宾语 ≥2 字),
 * 而且作废是**可还原**的、在「已作废」里看得见 —— 代价远小于"两条矛盾记忆永久并列"。
 */
const collapseReversals = (store: MemoryStoreData): number => {
	const active = store.memories.filter(isActiveMemory)
	if (active.length < 2) return 0
	// 按创建时间排: 同一件事上"更早的说法"被"更晚的说法"取代
	const ordered = [...active].sort((a, b) => (a.createdAt - b.createdAt) || a.id.localeCompare(b.id))
	const tombs = new Set(store.tombstones?.map(t => t.id))
	const legacy = active.filter(item => item.sourceKind === "rule" && !item.sourceMessages?.length &&
		!!item.sourceTs && !item.deletedAt && !tombs.has(item.id) && !memoryBlocked(store, item))
	const {replaced, favorites} = legacyFoodReplacements(legacy, () => {
		try {
			return filterMemoryMessages(store, loadChat(false).filter(m => !m.error && !m.parts?.length &&
				m.ts > (store.resetAt ?? 0) && m.ts <= Date.now() && /不再喜欢|不喜欢|不爱/.test(m.content)))
		} catch { return [] } // Without the original journal, ordinary likes remain independent.
	})
	const hit = new Set(replaced.keys())
	for (let i = 0; i < ordered.length; i += 1) {
		for (let j = i + 1; j < ordered.length; j += 1) {
			if (hit.has(ordered[i].id)) break
			// 同一毫秒的并列: **判不出谁先谁后就不动** (载入时自动改数据, 宁可不收)
			if (ordered[i].createdAt === ordered[j].createdAt) continue
			if (isReversal(ordered[i].content, ordered[j].content)) hit.add(ordered[i].id)
		}
	}
	if (!hit.size) return 0
	const now = Date.now()
	store.memories = store.memories.map(m => {
		const updatedAt = Math.max(now, m.updatedAt + 1)
		if (hit.has(m.id)) return {...m, invalidAt: now, supersededBy: replaced.get(m.id) ?? m.supersededBy, updatedAt}
		const favorite = favorites.get(m.id)
		return favorite && !contentBlocked(store, favorite) ? {...m, content: favorite, updatedAt} : m
	})
	console.log(`[mem] 存量改口收敛: 作废旧说法 ${hit.size} 条 (可还原)`)
	return hit.size
}

/* ---------------- 记忆块 (P1): 迁移与悬空引用清理 ---------------- */

/**
 * 清掉块里已经不存在的条目引用 (条目被用户删除、或被"存量去重"合并掉了)。
 * 只清引用, **不删块本身** —— 块的 topic/summary 仍有价值 (时间线上"那段时间聊过什么"
 * 不该因为某条被删就消失)。块视图对悬空引用也会再兜一层过滤 (双保险)。
 */
export const pruneBlockRefs = (store: MemoryStoreData): boolean => {
	const blocks = store.blocks
	if (!blocks?.length) return false
	const alive = new Set(store.memories.map(m => m.id))
	let changed = false
	for (const b of blocks) {
		const kept = b.itemIds.filter(id => alive.has(id))
		if (kept.length !== b.itemIds.length) {
			b.itemIds = kept
			changed = true
		}
	}
	return changed
}

/**
 * v1 → v2 迁移 (P1, **行为不变**): 给没有 blocks 的旧库补一个「早期记忆」块, 把现有条目
 * 原样挂进去 (内容/类型/时间/重要度**一个字不改**), 并写 schemaVersion=2。
 *
 * - 幂等: 磁盘上已有 schemaVersion ≥ 2 就直接返回 false, 不重复迁移;
 * - 迁移前把 memory.json 原文另外存一份 `memory.v1-backup.json` (**只写一次**:
 *   已存在就不覆盖, 免得把最早的 v1 快照换成迁移后被改过的半成品);
 * - 空库也照样标版本, 否则每次载入都重试迁移。
 * @param rawMain 迁移前磁盘上的 memory.json 原文 (用于 v1 快照)
 * @returns 是否发生了迁移 (调用方据此立即落盘 + 作废"零变化跳写"依据)
 */
const migrateToBlocks = (store: MemoryStoreData, rawMain: string): boolean => {
	if ((store.schemaVersion ?? 0) >= MEMORY_SCHEMA_VERSION) {
		// 版本已是 v2: 只兜底补数组 (坏数据/半截写入), 不算迁移
		if (!Array.isArray(store.blocks)) store.blocks = []
		return false
	}
	if (rawMain && !readFile(FILE_V1)) writeFile(FILE_V1, rawMain)
	if (!Array.isArray(store.blocks)) store.blocks = []
	if (!store.blocks.length && store.memories.length) {
		const times = store.memories.map(m => m.createdAt || 0).filter(t => t > 0)
		store.blocks.push({
			id: "blk-legacy",
			fromTs: times.length ? Math.min(...times) : 0,
			toTs: times.length ? Math.max(...times) : 0,
			msgCount: 0,          // 0 = 不是由某段对话总结出来的 (迁移块)
			topic: "早期记忆",
			summary: "",
			createdAt: Date.now(),
			// 含已作废条目: 它仍属于这段历史 (记忆库的「已作废」区照旧单独展示、可还原)
			itemIds: store.memories.map(m => m.id),
		})
	}
	store.schemaVersion = MEMORY_SCHEMA_VERSION
	console.log(`[mem] 记忆结构已迁移到 v${MEMORY_SCHEMA_VERSION}: 挂起 ${store.memories.length} 条旧记忆`)
	return true
}

/**
 * 载入路径的落盘约定: lastWrittenRaw 表示"本实例最近一次**成功写盘**的内容"。
 * applySessionTombstones / backfillDecay / collapseMemories / trimSummariesToMax 都会改动
 * cache 但**不写盘**, 因此必须作废这个标记 —— 否则随后的 flushPersist 会命中"零变化跳写"
 * (json === diskRaw) 而跳过落盘, 表现为"只在内存生效、重启后复原"。摘要裁剪与归档折叠实测踩到过。
 */
const load = (): MemoryStoreData => {
	if (cache) return cache
	const rawMain = readFile(FILE)
	lastWrittenRaw = rawMain || null
	let store = tryParse(rawMain)
	if (store) {
		cache = applySessionTombstones(store)
		backfillDecay(cache)
		const collapsed = collapseMemories(cache)
		// 存量改口收敛 (「我想养猫」+「我不想养猫了」并存时把更早的作废): 与重复收敛同一档,
		// 属"载入时自动改数据", 所以判据必须紧 + 可还原 (见 collapseReversals 注释)
		const reversalFixed = collapseReversals(cache) > 0
		// 记忆块迁移 (P1): 只在 v1 库上跑一次, 幂等; 顺带清掉块里的悬空引用
		const migrated = migrateToBlocks(cache, rawMain)
		const pruned = pruneBlockRefs(cache)
		const trimmed = trimSummariesToMax() > 0
		// 上面几步都可能改动了 cache 而未写盘 → 作废跳写依据
		if (cache !== store || trimmed || collapsed || reversalFixed || migrated || pruned) lastWrittenRaw = null
		// 必须**立即**落盘, 不能用 persist() 的 400ms 防抖: 那会在载入时排一个延迟写,
		// 把这 400ms 内别处 (另一实例 / 调用方刚写入) 的新内容用"载入时的陈旧快照"盖掉。
		if (trimmed || collapsed || reversalFixed || migrated || pruned) flushPersist()
		return cache
	}
	// 主文件缺失/损坏: 尝试从备份恢复 (自愈)
	store = tryParse(readFile(FILE_BAK))
	if (store) {
		cache = applySessionTombstones(store)
		backfillDecay(cache)
		collapseMemories(cache)
		collapseReversals(cache)
		migrateToBlocks(cache, readFile(FILE_BAK))
		pruneBlockRefs(cache)
		trimSummariesToMax()
		// 用恢复的数据(已补字段)回写主文件; 损坏的旧内容留档备查
		const json = JSON.stringify(cache)
		if (!unreadableFiles.has(FILE) && commitMemorySnapshot(rawMain, json) === "ok") lastWrittenRaw = json
		if (rawMain) writeFile(`${FILE}.corrupt-${Date.now()}`, rawMain)
		return cache
	}
	// 备份也没有: 清空, 损坏内容留档
	if (rawMain) writeFile(`${FILE}.corrupt-${Date.now()}`, rawMain)
	cache = {
		...EMPTY_MEMORY_STORE,
		memories: [],
		summaries: [],
		summarizedMsgCount: 0,
		trimmedMsgCount: 0,
		tombstones: [], // 新数组: 别与 EMPTY_MEMORY_STORE 共享引用, 否则 markDeleted 会污染常量
		blocks: [],     // 同理: 共享引用会让 push 污染常量
		deletedBin: [],
	}
	return cache
}

/**
 * 旧数据兼容: 早期 memory.json 的记忆没有 decayDays 字段,
 * 按 type 补默认衰减周期 (core=null 永久, fact 365 天…), 并回写一次.
 */
const backfillDecay = (store: MemoryStoreData): void => {
	let changed = false
	store.memories = store.memories.map(m => {
		// 只补"缺字段"的旧数据; null = 永不衰减 (显式记住/固定/目标), 不能当缺字段覆写 ——
		// 否则每次重启都会把永久记忆改回可衰减, 几个月后 expireMemories 会把它们清掉
		if (m && m.decayDays !== undefined) return m
		changed = true
		return {...m, decayDays: m ? defaultDecayDays(m.type) : null}
	})
	if (changed) {
		lastWrittenRaw = null   // 内存已改但未写盘 → 作废跳写依据 (见 load 的落盘约定)
		persist()
	}
}

/* ---------------- 持久化 (防抖 + 串行, 根治并发写覆盖) ---------------- */
/** 防抖窗口: 多次修改合并成一次写盘 */
const PERSIST_DEBOUNCE_MS = 400
let persistTimer: ReturnType<typeof setTimeout> | null = null
/** 串行写队列: 一次只写一个文件快照, 杜绝交错覆盖 */
let writeQueue: Promise<unknown> = Promise.resolve()
let lastPersistError = ""
let backupDirty = false
let retryCount = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null

const schedulePersistRetry = (): void => {
	if (retryTimer || retryCount >= 3) return
	retryTimer = setTimeout(() => {
		retryTimer = null
		retryCount++
		flushPersist()
	}, 1000 * (retryCount + 1))
}

/**
 * 持久化 (防抖): 300ms 内的多次改动合并成一次写盘.
 * 写盘走串行队列, 每次写"当时的 cache 快照", 防止并发交错.
 */
const persist = (): void => {
	if (!cache) return
	if (persistTimer) clearTimeout(persistTimer)
	persistTimer = setTimeout(() => {
		persistTimer = null
		flushPersist()
	}, PERSIST_DEBOUNCE_MS)
}

/**
 * 立即落盘 (串行队列): 写当前 cache 的快照.
 * 双实例防线 (主 App / 悬浮窗各持一份 cache): 磁盘内容若不是"本实例上次写的"
 * (说明被另一实例改过), 先把它并进 cache 再写 —— id 并集 + 游标取 max,
 * 避免任何一方的陈旧 cache 全量覆盖弄丢对方已落盘的记忆/总结.
 * 本会话删除过的 id 有墓碑, 不会被磁盘旧副本复活; 合并后顺带封顶摘要条数.
 */
const flushPersist = (): void => {
	if (!cache) return
	writeQueue = writeQueue.then(async () => {
		try {
			for (let attempt = 0; attempt < 4; attempt++) {
				const diskRaw = readFile(FILE)
				if (unreadableFiles.has(FILE)) { schedulePersistRetry(); return }
				if (diskRaw && !tryParse(diskRaw) && !tryParse(readFile(FILE_BAK))) {
					lastPersistError = "记忆文件损坏，已保留原文件并暂停保存"
					return
				}
				// 主文件为空时，不能拿不完整的缓存覆盖尚未读到的备份。
				if (!tryParse(diskRaw) && unreadableFiles.has(FILE_BAK)) {
					const backup = tryParse(readFile(FILE_BAK))
					if (unreadableFiles.has(FILE_BAK)) { schedulePersistRetry(); return }
					if (backup) adoptFromDisk(backup)
				}
				if (!skipDiskMerge) {
					const disk = tryParse(diskRaw)
					if (disk && diskRaw !== lastWrittenRaw) {
						adoptFromDisk(disk)
						trimSummariesToMax()

					}
				} else {
					skipDiskMerge = false
				}
				const json = JSON.stringify(cache)
				// 零变化跳写: 内容与磁盘完全一致时不落盘 (否则无待办分支每轮对话都全量双写,
				// 白磨 flash 且拉大双实例竞态窗口)
				if (diskRaw !== null && json === diskRaw) {
					lastWrittenRaw = json
					if (backupDirty) {
						backupDirty = !saveMemoryReplica(json)
						if (backupDirty) { lastPersistError = "备份尚未保存"; schedulePersistRetry() }
						else { lastPersistError = ""; retryCount = 0 }
					}
					return
				}
				// 主文件 + 备份双写: 任一损坏都能从另一份恢复
				if (!cache) return
				// Failed publication may leave a tentative local revision. Only the selected
				// durable snapshot determines the next revision, including on retry.
				cache.revision = (tryParse(diskRaw)?.revision ?? 0) + 1
				const next = JSON.stringify(cache)
				const result = commitMemorySnapshot(diskRaw, next)
				if (result === "conflict") continue
				const ok1 = result === "ok"
				const ok2 = ok1 && saveMemoryReplica(next)
				backupDirty = ok1 && !ok2
				if (ok1) lastWrittenRaw = next
				if (!ok1 || !ok2) {
					lastPersistError = ok1 ? "备份尚未保存" : "记忆尚未保存，请检查存储权限"
					schedulePersistRetry()
					console.error("[mem] persist write failed", {ok1, ok2, file: FILE})
				} else { lastPersistError = ""; retryCount = 0 }
				return
			}
			lastPersistError = "另一个窗口正在更新记忆，稍后重试"
			schedulePersistRetry()
		} catch (e) {
			lastPersistError = "记忆保存失败"
			schedulePersistRetry()
			console.error("[mem] persist error", e)
		}
	}).finally(() => {
		if (typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") window.dispatchEvent(new CustomEvent("nori-memory-persist"))
	})
}

/** 立即落盘并等队列清空 (App 退后台/关闭前调用, 防丢) */
export const flushMemoryPersist = async (): Promise<boolean> => {
	if (persistTimer) {
		clearTimeout(persistTimer)
		persistTimer = null
		flushPersist()
	}
	else if (lastPersistError || backupDirty) flushPersist()
	await writeQueue
	return !lastPersistError && !backupDirty
}

/* ------------------------------------------------------------------ */
/* A3 (2026-10-08): 注入侧可观测 —— 把"静默失效"变成"看得见的失效"      */
/* ------------------------------------------------------------------ */

/**
 * **本次运行内**最后一次整理的结果（内存态，重启清空）。
 *
 * 为什么要它：整理失败此前**完全静默** —— 用户只会体感到"她怎么没记住"，
 * 却看不到"那一次调用失败了 / 模型返回空 / JSON 没解析出来"。
 * 持久化的"上次成功整理时间"另有出处（`memoryHealth().lastSummaryAt` 取自 summaries 的最新
 * createdAt，重启后仍在），这里只补"最新一次是成是败、为什么"。
 */
let lastOrganize: {at: number; ok: boolean; note: string} | null = null

/** 整理结果登记（成功/失败都记；供 memoryHealth 与界面展示） */
const noteOrganize = (ok: boolean, note = ""): void => { lastOrganize = {at: Date.now(), ok, note} }

export interface MemoryHealth {
	lastPersistError: string
	/** 生效条数（会注入、会召回） */
	active: number
	/** 已收起（不计入 60/300，但仍在库里可见、可一键「留下」） */
	faded: number
	/** 已作废（被新说法取代，可还原） */
	invalid: number
	/** 库里条目总数（含已收起 / 已作废） */
	total: number
	summaries: number
	blocks: number
	deleted: number
	/** **持久**的上次成功整理时间（所有摘要里最新的 createdAt；重启后仍在） */
	lastSummaryAt: number | null
	/** 本次运行内最后一次整理（含失败原因）；重启后为 null */
	lastOrganize: {at: number; ok: boolean; note: string} | null
	/** 已记录多少次注入（诊断开关关着时恒为 0） */
	injects: number
	/** 上一轮注入的明细（诊断开关关着时恒为 null） */
	lastInject: MemInjectRecord | null
}

/**
 * 记忆健康快照（A3）：一次拿齐"库有多少 / 有多少不生效 / 上次整理成没成 / 上一轮注入了啥"。
 *
 * 计数部分**不依赖诊断开关**（它们只是数组长度，零敏感信息），
 * 所以"她怎么不记得我了"这类问题至少有半截答案随时可见；
 * 注入**明细**才需要打开开关（明细里含主人的原话与记忆内容，与整理诊断同一隐私口径）。
 */
export const memoryHealth = (): MemoryHealth => {
	const store = load()
	const summaries = store.summaries ?? []
	let lastSummaryAt: number | null = null
	for (const s of summaries) if (lastSummaryAt === null || (s.createdAt ?? 0) > lastSummaryAt) lastSummaryAt = s.createdAt ?? 0
	return {
		lastPersistError,
		active: store.memories.filter(isActiveMemory).length,
		faded: store.memories.filter(m => !!m.fadedAt && !m.invalidAt).length,
		invalid: store.memories.filter(m => !!m.invalidAt).length,
		total: store.memories.length,
		summaries: summaries.length,
		blocks: (store.blocks ?? []).length,
		deleted: (store.deletedBin ?? []).length,
		lastSummaryAt,
		lastOrganize: lastOrganize ? {...lastOrganize} : null,
		injects: injectCount(),
		lastInject: lastInjectRecord(),
	}
}

/**
 * 记一次已确认的远端注入（A3）。
 *
 * `ranked` 必须是**真正渲染进上下文**的那几条（与 `buildMemoryBlock` 同源），
 * 否则这里的"上轮注入 6 条"又变成一句没法核对的空话（"取数与渲染数一致"那条纪律同样适用）。
 */
const diagInject = (
	source: MemInjectSource,
	query: string,
	limit: number,
	ranked: readonly {item: MemoryItem; score: number}[],
	considered: number,
	matched: number,
	note = "",
	recall?: RecallMetrics,
	goalIncluded = false,
): void => {
	recordInject({
		source,
		query: String(query ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
		limit,
		hits: ranked.map(({item, score}) => ({
			id: item.id,
			c: item.content.slice(0, 60),
			t: item.type,
			s: Math.round(score * 1000) / 1000,
			// 别名确实参与了命中 (正文也命中时同样标 true —— 这时候 kw 是"锦上添花")
			...(item.kw?.length && kwOverlapCount(tokenize(String(query ?? "")), item) > 0 ? {kw: true} : {}),
		})),
		considered,
		matched,
		note,
		...(goalIncluded ? {goalIncluded} : {}),
		...(recall ? {recall: {...recall, injected: ranked.length}} : {}),
	})
}

export const memoryStats = (): {memoryCount: number; summaryCount: number; fadedCount: number; deletedCount: number} => {
	const store = load()
	return {
		// memoryCount 保持旧语义 (库里条目总数, 含作废/已收起), 免得改动既有调用方的预期
		memoryCount: store.memories.length,
		summaryCount: store.summaries.length,
		fadedCount: store.memories.filter(m => !!m.fadedAt && !m.invalidAt).length,
		deletedCount: (store.deletedBin ?? []).length,
	}
}

/** 展示用数据: 完整记忆列表 (重要性优先) + 历史总结列表 (新→旧) */
export interface MemoryViewData {
	memories: MemoryItem[]
	summaries: MemorySummary[]
}

/** 已作废记忆 (被新信息取代的那些) —— 供记忆库的"历史"折叠展示与还原 */
export const listInvalidMemories = (): MemoryItem[] => {
	const store = load()
	return store.memories
		.filter(m => !!m.invalidAt)
		.sort((a, b) => (b.invalidAt ?? 0) - (a.invalidAt ?? 0))
}

/** 记忆库"块视图"数据 (P4 UI 与 P5 近况注入共用): 块 + 按 id 解析出的条目 */
export interface MemoryBlockView {
	block: MemoryBlock
	/** 解析出的条目 (**含已作废的**: 调用方自己按 isActiveMemory 决定怎么展示) */
	items: MemoryItem[]
}

/**
 * 块视图: 按区间正序返回全部块, 并把 `itemIds` 解析成条目。
 * 解析时过滤悬空引用 (条目已被删/被合并) —— 兜住 pruneBlockRefs 没跑到的那一刻。
 * **块的顺序即时间线顺序**, 与存储顺序一致 (mergeStores 已按 fromTs 排序)。
 */
export const listBlocks = (): MemoryBlockView[] => {
	const store = load()
	const byId = new Map(store.memories.map(m => [m.id, m]))
	return (store.blocks ?? []).map(block => ({
		block,
		items: block.itemIds
			.map(id => byId.get(id))
			.filter((m): m is MemoryItem => !!m),
	}))
}

/**
 * **还挂在任何块之外的条目** (块视图的「未归类」桶)。
 *
 * 会出现这种条目的正常来源: ① 实时通道还开着时写下的条目 (P3 默认关, 但开关打开时会有);
 * ② 存量去重把两条并成一条后, 被合并掉的 id 从块里清掉, 而留下的那条不在块里;
 * ③ 早期迁移前的极端数据。UI 必须有个地方放它们, 否则"记忆在库里但界面看不到"。
 */
export const listUnblockedMemories = (includeInvalid = false): MemoryItem[] => {
	const store = load()
	const used = new Set<string>()
	for (const b of store.blocks ?? []) for (const id of b.itemIds) used.add(id)
	return store.memories
		.filter(m => !used.has(m.id) && (includeInvalid || isActiveMemory(m)))
		.sort((a, b) => (b.importance - a.importance) || (b.createdAt - a.createdAt))
}

/**
 * 展示列表。**默认只返回仍然有效的记忆** —— 作废的（被改口/纠正取代的）不参与展示与注入，
 * 但可以通过 `includeInvalid` 拿到（记忆库的"查看历史"用），也可以 `restoreMemory` 还原。
 */
export const listAll = (includeInvalid = false): MemoryViewData => {
	const store = load()
	const mems = includeInvalid ? [...store.memories] : store.memories.filter(isActiveMemory)
	return {
		memories: mems.sort((a, b) => (b.importance - a.importance) || (b.createdAt - a.createdAt)),
		summaries: store.summaries.filter(summary => !summaryEvidenceBlocked(store, summary.evidence, true, false)).sort((a, b) => b.createdAt - a.createdAt),
	}
}

/**
 * **作废**一条记忆 (改口/纠正): 不打墓碑、不删, 只写 `invalidAt`。
 * 之后的召回/注入/展示都会跳过它, 但用户可以一键还原 (见 restoreMemory)。
 *
 * 与 `deleteMemory` 的区别: 删除登记墓碑 (双实例落盘合并时不会被旧副本复活, 也不可还原);
 * 作废只是标记, 合并时按"较新的一份"取 (谁后写谁赢, 与其它字段同一套规则)。
 */
export const invalidateMemory = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	const m = store.memories.find(x => x.id === id)
	if (!m || m.invalidAt) return false
	// 同时刷 updatedAt, 并且**严格大于**原值:
	// 双实例落盘合并按"最后改动时间"取胜, 而 Date.now() 与旧 updatedAt 可能是**同一毫秒**
	// (实测: 刚写入的记忆马上被改口纠正) —— 平局时旧副本会按 accessCount 规则反吃回来,
	// 作废标记当场丢失 (T29-C 实测踩到: 内存里 invalidAt 有, 落盘合并后没了)。
	const now = Math.max(Date.now(), (m.updatedAt ?? m.createdAt ?? 0) + 1)
	store.memories = store.memories.map(x => (x.id === id ? {...x, invalidAt: now, updatedAt: now} : x))
	persist()
	return true
}

/** 还原一条被作废的记忆 (用户点"还原")。返回是否真的改了。 */
export const restoreMemory = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	const m = store.memories.find(x => x.id === id)
	if (!m || !m.invalidAt) return false
	store.memories = store.memories.map(x => {
		if (x.id !== id) return x
		const {invalidAt: _drop, supersededBy: _s, goalOutcome: _outcome, ...rest} = x
		// **必须严格大于"作废那一版"的 updatedAt** —— 不只是 invalidAt:
		// 作废时把 updatedAt 设成了 max(now, 旧值+1), 所以它可能正好是 invalidAt+1;
		// 只按 invalidAt+1 还原会与磁盘上那份**平局**, 而 core.newerMemory 平局时偏袒"已作废"
		// ⇒ 还原被静默吃掉 (T29-B 实测踩到, 见 tmp-memcheck/probe-restore-rollback.mjs)
		const base = Math.max(x.updatedAt ?? 0, x.invalidAt ?? 0)
		return {...rest, sourceTs: Math.max(Date.now(), base + 1), updatedAt: Math.max(Date.now(), base + 1)}
	})
	store.memories = reconcileSelfFacts(store.memories)
	persist()
	return true
}

/**
 * 已收起的记忆 (2026-09-28): 自动路径（到期 / 低频）的处置结果。
 * 与「已作废」的区别: 作废=被新说法取代(有替代者); 收起=不再重要/太久没提(无替代者)。
 * 两者都不注入、不召回, 但都在库里、都能一键还原。
 */
export const listFadedMemories = (): MemoryItem[] => {
	const store = load()
	return store.memories
		.filter(m => !!m.fadedAt && !m.invalidAt)
		.sort((a, b) => (b.fadedAt ?? 0) - (a.fadedAt ?? 0))
}

/** 「留下」一条被收起的记忆: 放回生效列表 (与作废还原同一套"严格递增 updatedAt"防平局逻辑) */
export const restoreFadedMemory = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	const m = store.memories.find(x => x.id === id)
	if (!m || !m.fadedAt) return false
	store.memories = store.memories.map(x => {
		if (x.id !== id) return x
		const {fadedAt: _f, fadedReason: _r, ...rest} = x
		const base = Math.max(x.updatedAt ?? 0, x.fadedAt ?? 0)
		return {...rest, updatedAt: Math.max(Date.now(), base + 1)}
	})
	persist()
	return true
}

/**
 * 把某条内容从**示例集**里摘掉（2026-09-29）。
 *
 * 规则（"例子跟着你的取舍走"）：
 * - **手动收起 / 删除** → 从**正例**摘掉（它不再是你"保留着的"东西）；
 * - **永久删除** → 正例与**反例**都摘掉（你都说"永久删"了，就别再把它当例子发给模型）；
 * - **自动收起不动示例集**：那是例行整理、不是你的取舍，动它会把例子慢慢磨没。
 * - 两边都空了 ⇒ 整个 `exampleSet` 清掉（回到提示词默认规则）。
 *
 * 注意示例是**截断过的**（≤24 字 + 省略号），所以比对用"前缀匹配"而不是全等。
 */
const stripFromExamples = (store: MemoryStoreData, content: string, alsoNeg: boolean): void => {
	const e = store.exampleSet
	if (!e || !content) return
	const norm = normalizeForCompare(content)
	if (!norm) return
	const hit = (t: string): boolean => {
		const x = normalizeForCompare(t.replace(/…$/, ""))
		return !!x && (x === norm || norm.startsWith(x))
	}
	e.pos = e.pos.filter(t => !hit(t))
	if (alsoNeg) e.neg = e.neg.filter(t => !hit(t))
	if (!e.pos.length && !e.neg.length) store.exampleSet = undefined
	// 本地刚改过 ⇒ 把 builtAt 顶到最新, 这样落盘合并时它一定赢过磁盘上那份旧副本
	else e.builtAt = Math.max((e.builtAt ?? 0) + 1, Date.now())
}

/** 手工收起只允许通过「留下」恢复，新的提取不会自动放回。 */
export const fadeMemoryManually = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	const m = store.memories.find(x => x.id === id)
	if (!m || !isActiveMemory(m)) return false
	fadeItems(store, [m], "manual")
	// 你亲手说"这条不重要" ⇒ 别再拿它当"该记"的例子
	stripFromExamples(store, m.content, false)
	persist()
	return true
}

/** 回收站里的条目 (用户手删的, 可还原; 按删除时间新→旧) */
export const listDeletedMemories = (): MemoryItem[] => {
	const store = load()
	return [...(store.deletedBin ?? [])].sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
}

/**
 * 撤销删除: 从回收站放回生效列表。
 * ⚠ 必须**同时清掉墓碑** —— 墓碑的作用是"别让磁盘旧副本把它带回来", 但还原是用户的显式意图,
 * 留着墓碑会让它在下次落盘合并时又被过滤掉 (表现为"还原了但重启又没了")。
 */
export const restoreDeletedMemory = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	const bin = store.deletedBin ?? (store.deletedBin = [])
	const idx = bin.findIndex(m => m.id === id)
	if (idx < 0) return false
	const {deletedAt: _d, ...item} = bin[idx]
	bin.splice(idx, 1)
	removeTombstone(id)
	setContentAction(store, item, "restored")
	store.memories = [
		...store.memories,
		{...item, updatedAt: Math.max(Date.now(), (item.updatedAt ?? item.createdAt ?? 0) + 1)},
	]
	persist()
	return true
}

/** 永久删除: 从回收站里也抹掉 (墓碑保留, 免得磁盘旧副本带回来); 同时把它从示例集里摘干净 */
export const deleteMemoryForever = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	const bin = store.deletedBin ?? []
	const item = bin.find(m => m.id === id)
	const before = bin.length
	store.deletedBin = bin.filter(m => m.id !== id)
	if (store.deletedBin.length === before) return false
	if (item) {
		setContentAction(store, item, "purged")
		suppressRelatedSummaries(store, item)
	}
	purgedIds.add(id)     // 磁盘上那份还没更新的回收站副本不许把它带回来 (见 adoptFromDisk)
	markDeleted([{id}])   // 已经在墓碑里也无妨 (markDeleted 会去重)
	// 你都点"永久删除"了: 正例/反例里都不该再留着它的文字 (用户 2026-09-29 明确要求)
	if (item?.content) stripFromExamples(store, item.content, true)
	persist()
	return true
}

/**
 * 从用户消息提取记忆并入库存 (规则法 + 记忆合并). 返回本次"净新增"条数.
 * 合并：严格判定为同一说法时刷新旧记忆，不重复堆叠。
 */
export const addMemoriesFromText = (text: string, source?: EvidenceMessage): number => {
	if (source && !matchesLiveSource(source, text)) return 0
	const store = syncMemoryFromDisk()
	const before = store.memories.length
	const liveAt = Math.max(Date.now(), store.memories.reduce((at, m) => Math.max(at, m.fadedAt ?? 0, m.sourceTs ?? 0), 0) + 1)
	const already = store.memories.find(m => isActiveMemory(m) && isSameContent(m.content, text))
	const fresh = extractMemories(text).map(m => ({...m, content: already?.content ?? m.content, sourceTs: source?.ts ?? liveAt,
		sourceMessages: source ? evidenceForFact(m.content, [source])?.sourceMessages : undefined, sourceKind: "rule" as const}))
	// 新的明确记住是独立授权，不还原旧身份，也不移除旧回收项或墓碑。
	if (/(?:记住|记着|别忘了|帮我记下|记一下)/.test(text)) {
		for (const m of fresh) if ((m.tags ?? []).includes("explicit")) {
			const keys = new Set(summaryFactKeys(m.content))
			const related = (store.contentActions ?? []).filter(action => deletedAction(action) &&
				(memoryContentKeys(m.content).includes(action.key) || action.summaryKeys?.some(key => keys.has(key))))
			if (!related.length) continue
			// 旧来源重放不产生新权限；缺来源的兼容入口只代表当前显式手工操作。
			if (source && (!source.id || !Number.isFinite(source.ts) || related.some(action =>
				(source.ts ?? 0) <= action.at || action.sourceMessages?.some(old => old.id === source.id)))) continue
			setContentAction(store, m, "authorized")
		}
	}
	const res = applyMerge(store, fresh)
	if (res.changed) persist()
	// 净新增 ≈ 长度差 (prune 可能删旧记忆, 仅作展示近似)
	return Math.max(0, store.memories.length - before)
}

/**
 * 偏好"方向词"表: 词 → 方向 (true = 喜欢侧, false = 不喜欢侧)。
 * 这些词只表达态度、不携带宾语语义, 比较时整体剥掉, 剩下的就是"同一个东西"。
 * 必须覆盖 EXTRACT_RULES 归一后的全部形态, 否则用户换个说法提同一件事会被当成
 * 两条不同记忆并存 (旧方向残留)。匹配按长度降序, 保证 "不喜欢" 不被 "喜欢" 抢先。
 */
const PREF_DIR_WORDS: Array<[string, boolean]> = [
	// 不喜欢侧 (长词优先)
	["不喜欢", false], ["不爱吃", false], ["不爱喝", false], ["不爱", false],
	["讨厌", false], ["反感", false], ["受不了", false], ["接受不了", false], ["无感", false],
	// 喜欢侧
	["喜欢", true], ["最爱", true], ["超爱", true], ["热爱", true], ["好爱", true], ["很爱", true], ["爱", true],
]

/** 方向词前面可能出现的"主语 + 时间/程度副词": 反复剥掉, 直到露出方向词 */
const PREF_PREFIXES = ["我", "自己", "最近", "现在", "一直", "平时", "超", "挺", "蛮", "很", "特别", "最", "好", "又", "还是", "真的", "已经", "本来", "其实"]

/**
 * **意愿/计划**的"否定"与"情态"词 (2026-09-27 加): 拆成两张表分别剥, 而不是把
 * 「不想/不打算/不去/不养」全部枚举 —— 枚举永远漏 (实测第一版就漏了「我不去北京了」:
 * 「不去」不在任何表里)。拆开后的判据:
 *
 *   方向 = 有没有否定词 (`WILL_NEG_WORDS`); 宾语 = 剥掉"否定 + 情态"后剩下的动词短语。
 *
 * 于是这些都能对上同一件事: 我想养猫 / 我不想养猫了 / 我不打算养猫了 / 我不养猫了
 *   → 方向 true,false,false,false; 宾语 养猫 ×4。
 *
 * 只放「不再/不」, **刻意不放「没/没有」**: 「我没去北京」是在说**过去没发生**,
 * 不构成对「我想去北京」的否定 —— 放进来会误作废计划类记忆 (实测反例见 probe ④)。
 * 也刻意不含「别」(更像对 Nori 说话, 不该拿来作废主人的计划)。
 */
const WILL_NEG_WORDS = ["不再", "不"]
/** 情态动词 (正面意愿): 长词优先, 「要」放最后 (否则「想要」会被「要」拆错) */
const WILL_MODAL_WORDS = ["想要", "想", "打算", "准备", "计划", "决定", "要"]
/**
 * 宾语以这些字开头时**不算意愿** —— 它们是"状态/身份"而不是"要做的事":
 * 「我不在家」+「我要在家」、「我没有猫」+「我要有猫」这类会被误当改口。
 * 判不出就先不做 (宁可漏收, 因为这条判据会自动作废用户数据)。
 */
const WILL_OBJ_BLOCK = /^(?:在|有|是|叫|姓)/

/**
 * 解析"意愿 + 宾语": 剥掉 主语 → 否定词 → 情态词, 剩下的是动词短语 (宾语)。
 * 既没有否定词也没有情态词 (普通事实/偏好) → null, 调用方据此跳过。
 */
const parseWill = (content: string): {obj: string; dir: boolean} | null => {
	let rest = stripSubjectPrefix(content)
	let neg = false
	for (const w of WILL_NEG_WORDS) {
		if (rest.startsWith(w)) { rest = rest.slice(w.length); neg = true; break }
	}
	let modal = false
	for (const w of WILL_MODAL_WORDS) {
		if (rest.startsWith(w)) { rest = rest.slice(w.length); modal = true; break }
	}
	if (!neg && !modal) return null
	rest = stripTail(rest)
	if (!rest || WILL_OBJ_BLOCK.test(rest)) return null
	return {obj: rest, dir: !neg}
}

/** 剥掉主语/时间副词前缀 (最多 3 层: "我最近特别想…") */
const stripSubjectPrefix = (content: string): string => {
	let rest = content.replace(/^[\s，,。.、]+/, "")
	for (let guard = 0; guard < 3; guard++) {
		const before = rest
		for (const p of PREF_PREFIXES) {
			if (rest.startsWith(p)) { rest = rest.slice(p.length); break }
		}
		if (rest === before) break
	}
	return rest
}

/** 剥掉尾部标点与语气词 (反复剥: "…了呀") */
const stripTail = (content: string): string => {
	let rest = content.replace(/[。！？!?，,、\s]+$/g, "")
	for (let guard = 0; guard < 4; guard += 1) {
		const before = rest
		rest = rest.replace(/(?:了|啊|呢|吧|嘛|哈|哟|哦|啦)+$/g, "")
		if (rest === before) break
	}
	return rest
}

/**
 * 解析"方向 + 宾语": 按给定词表剥掉方向词, 剩下的是宾语。
 * 找不到方向词 (普通事实/项目记忆) → null, 调用方据此跳过消解。
 */
const parseDirection = (content: string, table: Array<[string, boolean]>): {obj: string; dir: boolean} | null => {
	const rest0 = stripSubjectPrefix(content)
	let dir: boolean | null = null
	let rest = rest0
	for (const [w, d] of table) {
		if (rest.startsWith(w)) { rest = rest.slice(w.length); dir = d; break }
	}
	if (dir === null) return null
	rest = stripTail(rest)
	if (!rest) return null
	return {obj: rest, dir}
}

/**
 * 两条偏好是否"同一件事但方向相反" (= 用户改口)。
 * 「最喜欢下雨天」「我不喜欢下雨天了」→ 宾语均为 "下雨天", 方向相反 ⇒ true。
 * 同方向 (「喜欢下雨天」vs「我喜欢下雨天」) 一律 false —— 那是同义重复, 交给 merge 合并升级。
 * 宾语判据沿用原来的"相等或包含"(T27 有守卫: 「咖啡」/「每天喝咖啡」不会互相吞)。
 */
const isPrefReversal = (oldContent: string, newContent: string): boolean => {
	const oldTitle = quotedPreference(oldContent), newTitle = quotedPreference(newContent)
	if (oldTitle || newTitle) return !!oldTitle && !!newTitle &&
		oldTitle.value === newTitle.value && oldTitle.negative !== newTitle.negative
	const oldFood = foodPreference(oldContent), newFood = foodPreference(newContent)
	if (oldFood && newFood) return oldFood.value === newFood.value && oldFood.negative !== newFood.negative
	const a = parseDirection(oldContent, PREF_DIR_WORDS)
	const b = parseDirection(newContent, PREF_DIR_WORDS)
	if (!a || !b) return false
	if (a.dir === b.dir) return false
	return a.obj === b.obj || a.obj.includes(b.obj) || b.obj.includes(a.obj)
}

/**
 * 两条**意愿/计划**是否"同一件事但方向相反" (= 改口), 例如
 * 「我想养猫」↔「我不想养猫了」、「我要去北京」↔「我不去北京了」。
 *
 * 与 `isPrefReversal` 的两点不同 (都是为了**降误判**, 因为它现在跨类型生效):
 * ① 宾语判据只认**完全相等** —— 包含关系会误伤「我想买手机」vs「我不想买手机壳了」(两件东西);
 * ② 宾语至少 2 个字, 否则「我要」/「不要」这种半截话会命中。
 */
const isWillReversal = (oldContent: string, newContent: string): boolean => {
	const a = parseWill(oldContent)
	const b = parseWill(newContent)
	if (!a || !b) return false
	if (a.dir === b.dir) return false
	const na = normalizeForCompare(a.obj)
	const nb = normalizeForCompare(b.obj)
	return !!na && na.length >= 2 && na === nb
}

/** 不看模型也能判的"改口"总入口 (偏好族 ∪ 意愿族) */
const isReversal = (oldContent: string, newContent: string): boolean =>
	!temporaryPeriod(oldContent) && !temporaryPeriod(newContent) &&
	(isPrefReversal(oldContent, newContent) || isWillReversal(oldContent, newContent))

/**
 * **确定性反向消解**: 新事实与库内旧记忆构成改口 (方向相反 + 同一件事) → 把旧条**作废**
 * (不是删除: 留在文件里、进「已作废」、可一键还原)。
 *
 * 为什么要有它 (实机反馈 2026-09-27): 作废原本 100% 依赖模型输出 DELETE,
 * 而实测「我想养猫」→「我不想养猫了」时模型只答 ADD ⇒ 两条并存、没有任何历史。
 * 这条判据**跨类型**生效 (旧条是 project、新条是 preference 也能对上) —— 类型是模型标的,
 * 本来就不可靠 (同一次实测里同一件事被标成两种类型)。
 */
const reversalIds = (store: MemoryStoreData, fresh: MemoryItem[]): Set<string> => {
	const hit = new Set<string>()
	for (const it of fresh) {
		// 已作废的新条不参与: 它本就是"被推翻的那一条", 不该再去作废别人
		// (段内改口先把同批里被推翻的标掉, 见 invalidateIntraBatchReversals)
		if (!it.content || !isActiveMemory(it)) continue
		for (const old of store.memories) {
			if (!isActiveMemory(old) || !old.content) continue   // 作废条不参与 (别重复计数)
			if ((it.sourceTs ?? it.createdAt) < (old.sourceTs ?? old.createdAt)) continue
			if (hit.has(old.id)) continue
			// 同方向/无关的一律不动 (交给 merge 合并升级) —— 这条注释守着 T27 的反向守卫
			if (isReversal(old.content, it.content)) hit.add(old.id)
		}
	}
	return hit
}

const invalidateReversals = (store: MemoryStoreData, fresh: MemoryItem[]): number => {
	const now = Date.now()
	const hit = reversalIds(store, fresh)
	if (!hit.size) return 0
	store.memories = store.memories.map(m =>
		hit.has(m.id)
			? {...m, invalidAt: now, updatedAt: Math.max(now, (m.updatedAt ?? m.createdAt ?? 0) + 1)}
			: m
	)
	console.log(`[mem] 改口消解: 作废旧说法 ${hit.size} 条 (可还原)`)
	return hit.size
}

/**
 * **段内自相矛盾**消解 (P2): 同一次总结产出的条目里出现互为改口的两条时, 按**数组顺序**
 * 保留靠后的那条 (提示词要求模型只输出最终状态; 这里防的是模型没听话)。
 *
 * 为什么按数组顺序: 这是唯一可用的先后依据 —— 同一批条目的 createdAt 会落在同一毫秒,
 * 现有 collapseReversals 对"同毫秒并列"刻意不动手 (判不出先后就不改数据), 所以必须在
 * 写入前定序。作废而不是删除: 与全库一致的语义 (留在「已作废」可还原)。
 *
 * @returns 被作废的条数
 */
const invalidateIntraBatchReversals = (fresh: MemoryItem[]): number => {
	if (fresh.length < 2) return 0
	const now = Date.now()
	const hit = new Set<string>()
	for (let i = 0; i < fresh.length; i += 1) {
		for (let j = i + 1; j < fresh.length; j += 1) {
			if (hit.has(fresh[i].id)) break
			if (!fresh[i].content || !fresh[j].content) continue
			if (isReversal(fresh[i].content, fresh[j].content)) hit.add(fresh[i].id)
		}
	}
	if (!hit.size) return 0
	for (const it of fresh) {
		if (!hit.has(it.id)) continue
		it.invalidAt = now
		it.updatedAt = Math.max(now, (it.updatedAt ?? it.createdAt ?? 0) + 1)
	}
	console.log(`[mem] 段内改口: 作废同批内被推翻的 ${hit.size} 条 (可还原)`)
	return hit.size
}

/** 内部: 应用合并结果到 store (升级旧记忆 + 追加新增 + 类型化过期 + 遗忘清理).
 *  返回 {added 净新增条数, updated 被升级旧条数, changed 是否发生变化} —— 计数用于
 *  "记住了"气泡门控: 走 merge 兜底升级(如新说法更完整)也算 updated, 不然真升级不弹泡. */
const canReassertFact = (store: MemoryStoreData, previous: MemoryItem, current: MemoryItem): boolean => {
	if (!previous.supersededBy || !current.sourceTs || !current.sourceMessages?.length) return false
	const replacement = store.memories.find(item => item.id === previous.supersededBy)
	if (!replacement || current.sourceTs <= Math.max(previous.sourceTs ?? previous.createdAt,
		replacement.sourceTs ?? replacement.createdAt)) return false
	return !current.sourceMessages.some(source => previous.sourceMessages?.some(old => old.id === source.id))
}

const writableItems = (store: MemoryStoreData, fresh: MemoryItem[]): MemoryItem[] =>
	fresh.filter(it => !memoryBlocked(store, it) && !store.memories.some(m =>
		isSameContent(m.content, it.content) && ((m.invalidAt &&
			!(m.goalOutcome && it.sourceKind === "manual" && it.tags.includes(TAG_GOAL)) && !canReassertFact(store, m, it)) ||
			(m.fadedAt && (m.fadedReason === "manual" || (it.sourceTs ?? 0) <= m.fadedAt)))))
const applyMerge = (store: MemoryStoreData, fresh: MemoryItem[]): {added: number; updated: number; changed: boolean; invalidated: number; expired: number; lowvalue: number; revived: number; addedItems: MemoryItem[]; updatedItems: MemoryItem[]} => {
	fresh = writableItems(store, fresh)
	// ① 改口消解 (先于 mergeMemories): 同一件事 + 方向相反 → 把**旧条作废**, 让最新方向落库.
	// 必须在 merge 之前做: mergeMemories 的"取长保留"策略会把更长的旧方向当更完整,
	// 导致用户改口("我不喜欢下雨天了"→"我喜欢下雨天")时方向反而保留旧的.
	//
	// 2026-09-27 两点变更:
	//   - 由"真删(墓碑)"改为**作废**(可还原) —— 与 AI 决策 DELETE 的语义统一, 误判代价从"永久丢"降到"点一下";
	//   - 判据从"偏好族 + 要求新旧都是 preference"放宽为 `isReversal`(偏好族 ∪ 意愿族, **跨类型**),
	//     因为实机「我想养猫」(project) →「我不想养猫了」(preference) 被类型不一致整条漏掉 (见 isWillReversal 注释)。
	let invalidated = invalidateReversals(store, fresh)
	// 自动收起只由收起之后的新证据恢复；手动收起保持不生效。
	const revived = reviveFaded(store, fresh)
	const {added, updated} = mergeMemories(fresh, store.memories)
	if (updated.length) {
		const upd = new Map(updated.map(u => [u.id, u]))
		store.memories = store.memories.map(m => upd.get(m.id) ?? m)
	}
	if (added.length) {
		store.memories = [...store.memories, ...added]
	}
	const beforeInvalid = store.memories.filter(m => !!m.invalidAt).length
	store.memories = reconcileSelfFacts(store.memories)
	invalidated += store.memories.filter(m => !!m.invalidAt).length - beforeInvalid
	// 类型化到期 (④): 每次写库惰性处理过期的随口偏好/一次性事件 (显式记住永不参与)。
	// **2026-09-28 改语义: 到期 = 收起(fadedAt), 不再真删** —— 用户明确担心误删之后彻底不记;
	// 收起后仍在库里可见、「留下」一键可还原, 且叙事层面还有历史总结兜底。
	// (墓碑只用于"用户手删"; 自动路径不该产生不可逆的结果)
	const expired = pickExpiredMemories(store.memories)
	if (expired.length) fadeItems(store, expired, "expired")
	// 遗忘机制: 超限(内部判断)后清理低频旧记忆 —— 同样是**收起**而不是删除
	const dropped = pruneMemories(store.memories)
	if (dropped.length) fadeItems(store, dropped, "lowvalue")
	return {
		added: added.length,
		updated: updated.length,
		invalidated,
		// 诊断日志用 (P1): 本批触发的"收起"与"复活"各有几条 —— 此前只打 console, 设备上看不见
		expired: expired.length,
		lowvalue: dropped.length,
		revived,
		changed: added.length > 0 || updated.length > 0 || invalidated > 0 ||
			expired.length > 0 || dropped.length > 0 || revived > 0,
		// 供块归属用 (P2): 本段**真正进库**的条目 (新增 + 被升级), 不是"请求写入的"
		addedItems: added,
		updatedItems: updated,
	}
}

/**
 * **收起**一批记忆（2026-09-28）：自动路径（到期 / 低频）唯一的处置方式。
 *
 * 为什么不是删除：用户明确担心「误删掉之后模型一点都不记了」。收起后
 * ①仍在文件里（记忆库「已收起」折叠区可见、可一键「留下」）；
 * ②命中该内容的已知摘要暂不注入，恢复后可重新使用；
 * ③与 `invalidAt` 分工清楚：作废=被新说法取代，收起=不再重要/太久没提。
 *
 * `updatedAt` 必须**严格大于**原值：双实例落盘合并按"最后改动时间"取胜，
 * 同一毫秒会平局，而平局规则偏向"已收起"那一份（见 newerMemory）—— 但仍要严格递增，
 * 否则另一实例上"还没收起"的副本可能凭 lastAccessedAt 反超（作废当年踩过同样的坑）。
 */
const fadeItems = (store: MemoryStoreData, items: readonly MemoryItem[], reason: "expired" | "lowvalue" | "manual"): number => {
	if (!items.length) return 0
	const now = Date.now()
	const ids = new Set(items.map(it => it.id))
	store.memories = store.memories.map(m =>
		ids.has(m.id) && isActiveMemory(m)
			? {...m, fadedAt: now, fadedReason: reason, updatedAt: Math.max(now, (m.updatedAt ?? m.createdAt ?? 0) + 1)}
			: m
	)
	console.log(`[mem] 已收起 ${ids.size} 条 (原因: ${reason}; 可一键「留下」)`)
	return ids.size
}

/**
 * 自动收起的条目由更晚的新证据恢复，旧批次和手动收起不会自动放回。
 * 只认"同一件事"（`isSameContent`，与写入合并同一把尺子）；作废条**不复活**（那是被推翻的旧说法）。
 * @returns 复活条数
 */
const reviveFaded = (store: MemoryStoreData, fresh: readonly MemoryItem[]): number => {
	if (!fresh.length) return 0
	const faded = store.memories.filter(m => !!m.fadedAt && m.fadedReason !== "manual" && !m.invalidAt)
	if (!faded.length) return 0
	const now = Date.now()
	const hits = new Set<string>()
	for (const f of faded) {
		if (!f.content) continue
		for (const it of fresh) {
			if (!it.content) continue
			if ((it.sourceTs ?? 0) > (f.fadedAt ?? 0) && isSameContent(f.content, it.content)) { hits.add(f.id); break }
		}
	}
	if (!hits.size) return 0
	store.memories = store.memories.map(m =>
		hits.has(m.id)
			? {...m, fadedAt: undefined, fadedReason: undefined, updatedAt: Math.max(now, (m.updatedAt ?? m.createdAt ?? 0) + 1)}
			: m
	)
	console.log(`[mem] 之前收起的 ${hits.size} 条又被提到, 已放回生效`)
	return hits.size
}

/**
 * 写入一个记忆块 (P2): 把这段对话筛出的条目并进库, 并让块挂着它们。
 *
 * 归属规则 (关键设计, 决定记忆库块视图长什么样):
 * - 挂 = 本段**新增**的条目 + 本段**升级**但还没有归属的条目 (**避免孤儿**: 被升级的旧条
 *   若本来不在任何块里, 不挂就会在块视图里无处显示);
 * - 已经在别的块里的条目**不重复挂** —— 一条记忆只属于它最初出现的那个时间段,
 *   后面对它的提及只体现在"新块的 topic/summary"里, 记忆库不会同一条显示两遍。
 *
 * 逐句判重在这里被"块级合并"取代: 段内改口在提取时就被模型看成一件事的最终状态,
 * 跨块矛盾则由 applyMerge 里的确定性判据打 invalidAt (可还原)。
 */
const writeBlock = (
	store: MemoryStoreData,
	block: MemoryBlock,
	fresh: MemoryItem[],
): {added: number; updated: number; invalidated: number; expired: number; lowvalue: number; revived: number} => {
	const res = applyMerge(store, fresh)
	const alive = new Set(store.memories.map(m => m.id))
	const inAnyBlock = new Set<string>()
	for (const b of store.blocks ?? []) for (const id of b.itemIds) inAnyBlock.add(id)
	block.itemIds = [...new Set([...res.addedItems, ...res.updatedItems].map(m => m.id))]
		.filter(id => alive.has(id) && !inAnyBlock.has(id))
	const list = store.blocks ?? (store.blocks = [])
	const exist = list.find(b => b.id === block.id)
	if (exist) {
		// 双实例并发总结了同一区间 (区间指纹撞上): 合并成员而不是并存两个块
		exist.itemIds = [...new Set([...exist.itemIds, ...block.itemIds])]
		exist.topic = block.topic || exist.topic
		exist.summary = block.summary
		exist.evidence = block.evidence
		exist.createdAt = Math.max(exist.createdAt, block.createdAt)
	} else {
		list.push(block)
		// 按区间正序: 块视图的时间线顺序 (push 的顺序在双实例合并后不保证)
		list.sort((a, b) => (a.fromTs - b.fromTs) || a.id.localeCompare(b.id))
	}
	trimBlocksToMax()
	return {
		added: res.added,
		updated: res.updated,
		invalidated: res.invalidated,
		expired: res.expired,
		lowvalue: res.lowvalue,
		revived: res.revived,
	}
}

/** LLM 语义召回超时 (ms): 超过即放弃, 走关键词降级.
 *  设在 3s: 语义召回是"锦上添花", 不值得让每次对话都等太久 */
const LLM_TIMEOUT_MS = 3000

/** 给 Promise 加超时 (超时 reject) */
const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		const t = setTimeout(() => reject(new Error("timeout")), ms)
		p.then(
			(v) => { clearTimeout(t); resolve(v) },
			(e) => { clearTimeout(t); reject(e) },
		)
	})

/** Exact/normalized evidence checks are guards, not a semantic judge. */
const matchesFact = (text: string, fact: string): boolean => {
	const body = normalizeForCompare(fact).replace(/^(?:记住|用户|主人|我)(?:的)?[：:]?/, "")
	return (body.length >= 2 && normalizeForCompare(text).includes(body)) ||
		textMentionsMemory(text, {content: fact} as MemoryItem)
}
const evidenceForFact = (content: string, messages: readonly EvidenceMessage[], window?: FactRange) =>
	groundAutomaticFact(content, messages, matchesFact, window)

const matchesLiveSource = (source: EvidenceMessage, text: string): boolean =>
	source.role === "user" && source.origin !== "touch" && !!text.trim() &&
	(source.content === text || source.content === `[图片] ${text}`)

/**
 * 混合提取: 规则法 + LLM 法 (捕捉委婉表达). LLM 失败不影响规则结果.
 * @param text 用户消息
 * @param llmCall (prompt) => Promise<string> 调用聊天 LLM 返回提取 JSON
 * @returns 本次净新增条数 (展示用近似)
 */
export const addMemoriesWithLlm = async (
	text: string,
	llmCall: (prompt: string) => Promise<string>,
): Promise<number> => {
	const store = syncMemoryFromDisk()
	const generation = generationOf(store)
	const evidenceAt = Date.now()
	const before = store.memories.length
	let changed = applyMerge(store, extractMemories(text).map(m => ({...m, sourceTs: evidenceAt, sourceKind: "rule" as const}))).changed
	// LLM 提取 (可选增强, 失败/超时静默)
	try {
		const raw = await llmCall(buildLlmExtractPrompt(text))
		if (generationOf(syncMemoryFromDisk()) !== generation || store !== cache) return 0
		changed = applyMerge(store, parseLlmMemories(raw).filter(m => !isContextEvent(m.content) && evidenceForFact(m.content, [{role: "user", content: text}]))
			.map(m => ({...m, sourceTs: evidenceAt, sourceKind: "llm" as const}))).changed || changed
	} catch {
		// 忽略
	}
	if (changed) persist()
	return Math.max(0, store.memories.length - before)
}

/**
 * 把 LLM 分析返回的记忆去重合并后并入库存 (规则提取由调用方另行处理).
 * @returns 本次净新增条数 (展示用近似)
 */
export const mergeLlmMemories = (items: MemoryItem[]): number => {
	if (!items.length) return 0
	const store = load()
	const before = store.memories.length
	if (applyMerge(store, items).changed) persist()
	return Math.max(0, store.memories.length - before)
}

/* ------------------------------------------------------------------ */
/* Mem0 风格两段式: ① LLM 提取事实  ② LLM 决策入库 (ADD/UPDATE/DELETE)   */
/* ------------------------------------------------------------------ */

/** 入库决策调用超时 (ms): 超时/失败 → 退回"直接合并"兜底, 不影响入库 */
const DECISION_TIMEOUT_MS = 4000
/** 决策时最多给 LLM 看几条相似旧记忆 (控制提示词长度) */
const DECISION_CANDIDATES = 10

export interface MemoryWriteResult {
	/** 本次净新增条数 (近似) */
	added: number
	/** 被改写的旧记忆条数 (决策 UPDATE) */
	updated: number
	/** 被**显式删除**的矛盾旧记忆条数 (登记墓碑, 不可还原) */
	deleted: number
	/**
	 * 被**作废**的旧记忆条数 (2026-09-27 起, 决策 DELETE 走这条路)。
	 * 与 `deleted` 分开: 作废只是打 `invalidAt`、不再注入, 但留在文件里、用户可一键还原。
	 */
	invalidated: number
	/** 是否真的用上了 LLM 决策 (false = 走的直接合并兜底) */
	usedLlm: boolean
}

type MemoryModelCall = (prompt: string, candidatesAvailable?: () => boolean) => Promise<string>

/** A queued prompt may contain records unrelated to the source message. */
const candidatesCurrent = (versions: ReadonlyMap<string, string>): boolean => {
	const store = syncMemoryFromDisk()
	if (unreadableFiles.has(FILE)) return false
	const active = new Map(store.memories.filter(item => versions.has(item.id)).map(item => [item.id, item]))
	for (const [id, version] of versions) {
		const item = active.get(id)
		if (!item || !isActiveMemory(item) || decisionVersion(item) !== version || memoryBlocked(store, item)) return false
	}
	return true
}

/**
 * 把 AI 提取的事实写入记忆库 (Mem0 第二段: 更新决策).
 * 1. 用关键词召回与新事实相似的旧记忆作为候选; 没有候选 → 全是新信息, 直接合并 (省一次调用);
 * 2. 一次 LLM 调用做 ADD/UPDATE/DELETE/NONE 决策 (超时或解析失败 → 直接合并兜底);
 * 3. 决策只作用于本次提供且版本未变的候选；未被明确吸收的事实仍独立入库。
 *    (与库内重叠的会自动合并升级, 不会重复堆叠).
 * 好处: 判重与冲突由语义决定, 不再依赖"字符串包含", 也解决了改口/同义改写问题.
 */
export const applyLlmMemoryDecision = async (
	facts: MemoryItem[],
	llmCall: MemoryModelCall,
	sourceCurrent = () => true,
): Promise<MemoryWriteResult> => {
	const noWrite = {added: 0, updated: 0, deleted: 0, invalidated: 0, usedLlm: false}
	if (!facts.length || !sourceCurrent()) return noWrite
	const store = syncMemoryFromDisk()
	const generation = generationOf(store)
	facts = writableItems(store, facts).map(f => ({...f, tags: [...f.tags], kw: f.kw ? [...f.kw] : undefined,
		sourceMessages: readFactSources(f.sourceMessages)}))
	if (!facts.length) return noWrite
	/**
	 * 参与判重/候选/归属的旧记忆池 —— **只含仍然有效的**。
	 * 作废条 (invalidAt) 必须整体退出这条流水线, 否则三种事故都会发生:
	 * ① 被 AI 判成 UPDATE/NONE 吸收新事实 → 事实写进一条不注入的死条目 (静默丢信息);
	 * ② 成为 factOwner → 3b 处直接把新事实吸收掉 (同样丢信息);
	 * ③ 白白占掉候选名额, 把真正该判的活条目挤出去。
	 */
	/**
	 * 0) **确定性改口先从候选排除** (不看模型)，提交前再写作废状态。
	 * 否则模型可能对一条即将作废的条目
	 * 回 UPDATE (把新事实吸收进死条目 ⇒ 新信息丢失, 就是上面 ①② 那个坑)。
	 * 实测依据: 「我想养猫」→「我不想养猫了」时模型只答 ADD ⇒ 没有这一步就永远不作废
	 * (tmp-memcheck/probe-cross-type-reversal.mjs)。
	 */
	const proposedReversals = reversalIds(store, facts)
	const pool = store.memories.filter(m => isActiveMemory(m) && !isContextEvent(m.content) &&
		!proposedReversals.has(m.id) && !memoryBlocked(store, m))
	const poolVersions = new Map(pool.map(m => [m.id, decisionVersion(m)]))
	// 1) 选候选旧记忆: 关键词命中 + 最近更新 + 高重要 三路混合
	//    (只看关键词会漏掉"衰减严重的老记忆", 只看新旧又会漏掉相关的; 与语义召回同思路)
	//    候选用于判定调用成本；事实归属由返回的 factIds 明确指定。
	const candidates = new Map<string, MemoryItem>()
	let keywordHit = false
	for (let i = 0; i < facts.length; i += 1) {
		const factTokens = new Set(tokenize(facts[i].content))
		for (const hit of recallMemories(pool, facts[i].content, 5).hits) {
			candidates.set(hit.id, hit)
			// 注意: recallMemories 的阈值里含 importance/新鲜度等非语义项,
			// 一条"很新但完全不相关"的记忆也会过阈值 —— 这里必须真看词面重叠,
			// 否则"是否值得调 LLM"的成本控制会失效 (几乎每次都调).
			// 重叠强度闸: 单个常见 bigram ("我的/是一个") 太弱, 会退化成每条消息都调;
			// 要求 ≥2 个词元重叠, 或 1 个词元重叠且事实本身很短 (≤2 词元).
			// 【曾经的 bug】这里的 overlap 原先在"单条候选"内 early-break 计数, 最多数到 2 ——
			// 实测 (probe-mem-ab.mjs, 旧源码 A/B): 旧「我在准备考研考试」+ 新「我准备考研」
			// 只在「考研考试」这一个 bigram 上重叠, 数不到 2 ⇒ keywordHit 判为不命中 ⇒
			// 直接走 merge 兜底 (只认原文包含) ⇒ 库里两条并存 (llm 调用数=0)。
			// 另外它同时兼作"候选来源"的开关 (不命中时只保留词面召回候选), 所以判不中还会让
			// 同类型候选一并进不来 —— 两个后果叠在一起。
			if (hit.content) {
				let overlap = 0
				for (const tk of tokenize(hit.content)) {
					if (factTokens.has(tk)) overlap += 1
				}
				if (overlap >= 2 || (overlap >= 1 && factTokens.size <= 2)) keywordHit = true
			}
		}
		if (candidates.size >= DECISION_CANDIDATES) break
	}
	// 近重复补候选: "同一件事换说法"时词面 bigram 常只重叠 1 个, 既过不了上面的成本闸、
	// 也进不了 recallMemories 的结果 —— AI 判重根本看不到它们, 于是重复越攒越多。
	// 这里把 similarity ≥ NEAR_DUP_DICE 的旧记忆直接塞进候选并记为命中 (判重仍由 AI 做)。
	if (pool.length) {
		// 候选已满时不必再扫 (成本: O(事实数 × 库大小) 的纯字符串计算, 无 LLM 调用)
		const cap = DECISION_CANDIDATES * 2
		for (let i = 0; i < facts.length && candidates.size < cap; i += 1) {
			for (const m of pool) {
				if (candidates.size >= cap) break
				if (!m.content) continue
				if (contentSimilarity(m.content, facts[i].content) < NEAR_DUP_DICE) continue
				candidates.set(m.id, m)
				keywordHit = true
			}
		}
	}
	/**
	 * 同类兜底触发 ("我叫小明" vs "我的名字是小明" 这种**零字面重叠**的同义改写):
	 * 前两条候选路都建立在"有字面重叠"上 —— 零重叠的同义句词面怎么算都不够格, AI 永远看不到它们。
	 *
	 * 【曾经的 bug】这里原先的前置条件是 `!keywordHit`: 只要任一事实被词面召回到过候选
	 * (哪怕重叠只有 1 个 bigram、"是否值得调 LLM"的成本闸判为不值得), 同类兜底就整个不跑 ——
	 * 而那种"召回到了但闸没开"的候选本身又不足以触发决策 ⇒ 判重被静默跳过, 同义改写照样并存两条。
	 * 现在按**成本闸**判断: 闸没打开 (keywordHit=false) 时就把同类型旧记忆补进候选。
	 *
	 * 成本: 新建一个类型的事实会多一次决策调用 (AI 很快判 ADD/NONE 即结束);
	 * 换来的是"同义改写不再重复入库"。类型只有 6 个枚举, 比"全库都问一遍"划算得多。
	 */
	let typeFallbackHit = false
	if (pool.length && !keywordHit) {
		for (const m of pool) {
			for (let i = 0; i < facts.length; i += 1) {
				if (m.type !== facts[i].type) continue
				candidates.set(m.id, m)
				typeFallbackHit = true
			}
		}
	}
	const existing = [...candidates.values()].slice(0, DECISION_CANDIDATES)
	const offeredVersions = new Map(existing.map(m => [m.id, decisionVersion(m)]))
	// 决策前的严格归一化归属 (兜底去重用, 见 3b): 记下可确定是同一说法的旧条
	// 的那条旧记忆 id。必须在这里定下来 —— 决策的 UPDATE 会改写旧条文本, 事后现算会
	// 把被改写的旧条认成"包含该事实", 于是新事实全被吸收、真正的新信息反而丢了。
	const factOwner = new Map(facts.map(f => {
		let hit: string | null = null
		for (const m of pool) {
			if (!m.content || !sameDecisionFact(m.content, f.content)) continue
			if (hit) return [f.id, null] as const   // 多条旧条都包含 → 判不准, 交给 merge/用户
			hit = m.id
		}
		return [f.id, hit] as const
	}))
	// 成本控制: 只有**候选真有可能与事实是同一件事**时才花这次决策调用 ——
	// 字面重叠够强 (keywordHit) 或近重复/同类型兜底命中 (typeFallbackHit)。
	// 刻意不再"用最近/高重要记忆凑候选": 那种候选与事实多半无关, 决策基本全是 NONE,
	// 白白多一次调用; 需要它们的时候 (同类型) 已被上面的兜底覆盖。
	if (!existing.length || !(keywordHit || typeFallbackHit)) {
		const mres = applyMerge(store, facts)
		if (mres.changed) persist()
		return {
			added: mres.added, updated: 0, deleted: 0,
			invalidated: mres.invalidated, usedLlm: false,
		}
	}
	// 2) 决策 (容错: 失败就当没决策, 走合并兜底)
	let decisions: MemoryDecision[] = []
	try {
		const raw = await withTimeout(
			llmCall(buildLlmMemoryDecisionPrompt(
				facts.map(f => ({id: f.id, content: f.content, type: f.type})),
				existing.map(m => ({id: m.id, content: m.content, type: m.type})),
			), () => candidatesCurrent(offeredVersions)),
			DECISION_TIMEOUT_MS,
		)
		decisions = parseLlmMemoryDecision(raw)
	} catch {
		decisions = []
	}
	if (generationOf(syncMemoryFromDisk()) !== generation || cache !== store || !sourceCurrent()) return noWrite
	// Revalidate the exact records offered to this request, independently per candidate.
	facts = writableItems(store, facts)
	if (!facts.length) return noWrite
	const reversalInvalidated = invalidateReversals(store, facts)
	const allowedFacts = new Set(facts.map(f => f.id))
	decisions = decisions.filter(d => (!d.factIds || d.factIds.every(id => allowedFacts.has(id))) &&
		(d.event !== "UPDATE" || writableItems(store, [{...facts[0], content: d.text}]).length > 0))
	const {patches, invalidIds, absorbed} = planMemoryDecisions(decisions, facts, store.memories, offeredVersions)
	const now = Date.now()
	store.memories = store.memories.map(m => {
		const patch = patches.get(m.id)
		if (patch) return {...m, content: patch.text, sourceKind: "llm" as const,
			sourceTs: patch.sourceTs, sourceMessages: patch.sourceMessages, updatedAt: Math.max(now, m.updatedAt + 1)}
		if (invalidIds.has(m.id)) return {...m, invalidAt: now, updatedAt: Math.max(now, m.updatedAt + 1)}
		return m
	})
	const updated = patches.size, deleted = 0
	const invalidated = reversalInvalidated + invalidIds.size
	// A pre-request duplicate owner is valid only if it survived unchanged and active.
	for (let i = 0; i < facts.length; i += 1) {
		if (absorbed.has(i)) continue
		const owner = factOwner.get(facts[i].id)
		if (!owner || invalidIds.has(owner) || !store.memories.some(m => m.id === owner &&
			isActiveMemory(m) && decisionVersion(m) === poolVersions.get(owner))) continue
		absorbed.add(i)
		store.memories = store.memories.map(m => m.id === owner ? {...m, updatedAt: Math.max(now, m.updatedAt + 1)} : m)
	}
	const toWrite = absorbed.size ? facts.filter((_, i) => !absorbed.has(i)) : facts
	const mres = toWrite.length ? applyMerge(store, toWrite) : {added: 0, updated: 0, changed: false, invalidated: 0}
	if (mres.changed || updated || deleted || invalidated || absorbed.size) persist()
	// updated = 决策改写 + merge 升级 (新说法更完整时走 merge, 也该算"改写"供气泡门控)
	return {
		added: mres.added, updated: updated + mres.updated, deleted,
		invalidated: invalidated + mres.invalidated, usedLlm: decisions.length > 0,
	}
}

export interface SmartExtractResult extends MemoryWriteResult {
	/** 气泡提示内容 (优先 AI 提取结果, 否则规则结果) */
	tips: string[]
}

/**
 * 一站式记忆写入 (主界面/悬浮窗共用):
 * 规则提取免费先跑 (立即兜底, 也让 AI 决策能看到它), 然后 AI 提取 + 决策修正.
 * @param llmCall null = 只用规则 (AI 开关关闭 / 未配置 API)
 * @param recentContext 最近对话 (仅供 AI 理解指代, 不作为提取来源)
 */
export const extractMemoriesSmart = async (
	userText: string,
	llmCall: MemoryModelCall | null,
	recentContext: {role: string; content: string}[] = [],
	source?: EvidenceMessage,
	sourceAvailable: () => boolean = () => true,
): Promise<SmartExtractResult> => {
	const result: SmartExtractResult = {added: 0, updated: 0, deleted: 0, invalidated: 0, usedLlm: false, tips: []}
	if (!sourceAvailable() || (source && !matchesLiveSource(source, userText))) return result
	const generation = generationOf(syncMemoryFromDisk())
	const evidence = source ? {...source} : {role: "user", content: userText}
	const evidenceAt = evidence.ts ?? Date.now()
	const sourceCurrent = () => sourceAvailable() && (!source || (source.id === evidence.id && source.ts === evidence.ts && source.utcOffsetMinutes === evidence.utcOffsetMinutes &&
		source.revision === evidence.revision && source.role === evidence.role && source.origin === evidence.origin && source.content === evidence.content))
	// 1) 规则通道 (免费, 永远跑)
	try {
		const ruleItems = extractMemories(userText)
		result.added = addMemoriesFromText(userText, source)
		if (result.added > 0) result.tips = ruleItems.slice(0, 2).map(i => i.content)
	} catch (e) {
		console.error("[mem] rule extract failed:", e)
	}
	// 2) AI 通道 (可选; 寒暄/过短消息跳过, 省 token)
	if (!llmCall || shouldSkipLlmExtract(userText)) return result
	try {
		const raw = await llmCall(buildLlmExtractPrompt(userText, recentContext, evidence))
		if (generationOf(syncMemoryFromDisk()) !== generation || !sourceCurrent()) return result
		const facts = parseLlmMemories(raw).flatMap(m => {
			if (isContextEvent(m.content)) return [] // already handled verbatim by the rule channel
			const grounded = evidenceForFact(m.content, [evidence])
			return grounded ? [{...m, ...grounded, sourceTs: evidenceAt, sourceKind: "llm" as const}] : []
		})
		if (!facts.length) return result
		const write = await applyLlmMemoryDecision(facts, llmCall, sourceCurrent)
		result.added += write.added
		result.updated += write.updated
		result.deleted += write.deleted
		result.invalidated += write.invalidated
		result.usedLlm = write.usedLlm
		// 零新增/零改写 (重复说过的话) 不弹"记住了", 与规则通道的 added>0 门控一致
		if (write.added > 0 || write.updated > 0) {
			result.tips = facts.slice(0, 2).map(f => f.content) // AI 结果更准, 覆盖提示
		}
	} catch (e) {
		console.error("[mem] llm extract failed:", e)
	}
	return result
}

/** 低频记忆筛选 (预览与执行共用同一判定, 避免 UI 先判后删不一致) */
const staleDrop = (store: MemoryStoreData, staleDays: number, minImportance: number): MemoryItem[] => {
	if (!store.memories.length) return []
	const now = Date.now()
	const staleMs = staleDays * 24 * 3600 * 1000
	return store.memories.filter(it =>
		it.importance < minImportance &&
		now - Math.max(it.lastAccessedAt, it.createdAt) > staleMs &&
		it.accessCount < 2
	)
}

/**
 * 预览: 这次"清理低频记忆"会删几条 (不删).
 * 供 UI 决定是否值得先备份 —— 无效清理不该覆盖"清空前"的备份 (上次清空的撤销点).
 */
export const pruneStalePreview = (staleDays = 30, minImportance = 0.6): number =>
	staleDrop(load(), staleDays, minImportance).length

/**
 * 手动清理低频记忆: 删除超过 staleDays 未召回、且重要性低、使用次数少的记忆.
 * @returns 本次删除条数
 */
export const pruneStaleMemories = (staleDays = 30, minImportance = 0.6): number => {
	const store = syncMemoryFromDisk()
	const drop = staleDrop(store, staleDays, minImportance)
	if (!drop.length) return 0
	fadeItems(store, drop, "lowvalue")
	persist()
	return drop.length
}

/**
 * 只读召回候选；真正发送前重新校验，发送后按请求编号计数。
 */
export interface MemoryRecall {
	query: string
	searchQuery?: string
	metrics?: RecallMetrics
	generation: string
	limit: number
	ranked: {item: MemoryItem; score: number}[]
	exactId?: string
	versions: ReadonlyMap<string, string>
	considered: number
	matched: number
	source: MemInjectSource
	note: string
	historical?: boolean
	ambiguous?: boolean
}

export const historicalFactKey = (query: string): string | null => {
	if (!/以前|过去|原来|曾经|之前|旧/.test(query)) return null
	// Existing history UI also accepts an omitted subject, e.g. “以前的名字叫什么”.
	const abbreviated = query.replace(/以前|过去|原来|曾经|之前|旧/g, "").replace(/^[的\s]+/, "")
	return selfQueryFactKey(query) ?? (/^(?:名字|姓名|称呼)(?:叫|是|为|改)/.test(abbreviated) ? "self:name" : null)
}
const chatView = (store: MemoryStoreData, recent: readonly EvidenceMessage[]) =>
	temporaryContext(store, recent, memoryBlocked, summaryUsable)
type TemporaryView = ReturnType<typeof chatView>
const recallPool = (store: MemoryStoreData, query: string, search: string, view: TemporaryView,
	items = store.memories): MemoryItem[] => {
	if (unreadableFiles.has(FILE)) return []
	const key = historicalFactKey(query)
	const skipGoals = quietRequest(query) === "pause"
	const tombs = new Set(store.tombstones?.map(t => t.id))
	return items.filter(m => !(skipGoals && m.tags?.includes(TAG_GOAL)) && !m.deletedAt && !tombs.has(m.id) && view.eligible(m) && (key
		? !!m.invalidAt && !m.fadedAt && selfFact(m.content)?.key === key
		: isActiveMemory(m)) && recallSubjectMatches(search, m) && recallIntentMatches(query, m) && !memoryBlocked(store, m))
}

const recallVersions = (items: readonly {item: MemoryItem}[]): ReadonlyMap<string, string> =>
	new Map(items.map(({item}) => [item.id, decisionVersion(item)]))

/** 候选选择不更新次数、不记录已发送。 */
const rankRecall = (query: string, recent: readonly RecallTurn[]) => {
	const start = performance.now()
	const store = syncMemoryFromDisk()
	const checked = recent.length ? filterMemoryMessages(store, recent, true) : []
	const view = chatView(store, [...checked, {role: "user", content: query, ts: Date.now()}])
	// Earlier turns can determine a deadline locally. Only recent, current text can resolve a pronoun.
	const resolved = buildRecallQuery(query, view.history(checked.slice(-6)))
	const searchQuery = resolved.search
	const pool = resolved.unresolved ? [] : recallPool(store, query, searchQuery, view)
	const historicalKey = historicalFactKey(query)
	const historical = !!historicalKey
	const direct = directRecall(pool, historicalKey ?? selfQueryFactKey(query), historical)
	const food = foodQuestion(query)
	const searchable = historical || direct.ambiguous ? [] : food ? foodCandidates(food, direct.ordinary) : direct.ordinary
	const ordinaryLimit = MEMORY_BLOCK_LIMIT - (direct.exact ? 1 : 0)
	const primary = recallMemories(searchable, searchQuery, ordinaryLimit + KW_FALLBACK_LIMIT, true, view.eligible)
	const aliases = recallMemoriesByKeywords(searchable, searchQuery, KW_FALLBACK_LIMIT, view.eligible)
	const candidates = new Map(primary.ranked.map(r => [r.item.id, r]))
	for (const r of aliases.ranked) if (!candidates.has(r.item.id)) candidates.set(r.item.id, r)
	const ranked = diversifyHits([...candidates.values()].sort((a, b) => b.score - a.score), ordinaryLimit)
	let matched = candidates.size + direct.matches.length
	const source = !primary.ranked.length && aliases.ranked.length ? "keyword-kw" : "keyword"
	// Attribute questions can have no content tokens (“我喜欢什么”). Only explicit
	// subjects and interrogative predicates use this route, never incidental “喜欢”.
	const matchesPreference = preferenceQuestion(query)
	const preferences = food ? searchable : matchesPreference ? searchable.filter(matchesPreference) : []
	if (preferences.length) {
		for (const item of preferences) {
			if (ranked.length >= ordinaryLimit) break
			if (!ranked.some(r => r.item.id === item.id)) ranked.push({item, score: item.importance})
		}
		matched = Math.max(matched, preferences.length)
	}
	const structured = historical ? direct.matches.slice(0, MEMORY_BLOCK_LIMIT) : direct.exact ? [direct.exact] : []
	ranked.unshift(...structured.map(item => ({item, score: item.importance})))
	const selection: MemoryRecall = {query, searchQuery, generation: generationOf(store), limit: MEMORY_BLOCK_LIMIT, ranked,
		exactId: direct.exact?.id, versions: recallVersions(ranked),
		metrics: {elapsedMs: performance.now() - start, outcome: resolved.unresolved ? "unresolved" : "lexical",
			candidates: Math.max(matched, ranked.length), channels: {lexical: primary.ranked.length, alias: aliases.ranked.length, diverse: 0, recent: 0, important: 0},
			contextTurns: resolved.contextTurns, selected: ranked.length},
		considered: pool.length, matched, source, historical, ambiguous: direct.ambiguous,
		note: direct.ambiguous ? "同一字段存在冲突" : ranked.length ? "" : pool.length ? "正文与别名都没命中" : "库里没有生效记忆"}
	return {selection, searchable}
}

export const selectRecall = (query: string, recent: readonly RecallTurn[] = []): MemoryRecall =>
	rankRecall(query, recent).selection

/** 在真正发起请求前按 id 重新读取；整条放入预算，避免计数未发送的尾部。 */
export const materializeRecall = (selection: MemoryRecall, maxChars = 1800, recent: readonly EvidenceMessage[] = []) => {
	const store = syncMemoryFromDisk()
	return renderRecall(store, chatView(store, recent), selection, maxChars)
}

const renderRecall = (store: MemoryStoreData, view: TemporaryView, selection: MemoryRecall, maxChars = 1800): {
	text: string; ids: string[]; sourceIds?: string[]; exactText?: string; otherText?: string; ambiguous?: boolean
} => {
	if (!selection.limit || unreadableFiles.has(FILE) || generationOf(store) !== selection.generation) return {text: "", ids: []}
	const opening = selection.source === "opening"
	const search = selection.searchQuery ?? selection.query
	const currentKey = opening || selection.historical ? null : selfQueryFactKey(selection.query)
	const selected = new Set(selection.ranked.map(hit => hit.item.id))
	const relevant = store.memories.filter(item => selected.has(item.id) || (currentKey && selfFact(item.content)?.key === currentKey))
	const eligible = opening
		? relevant.filter(item => isActiveMemory(item) && view.eligible(item) && !item.deletedAt &&
			!store.tombstones?.some(t => t.id === item.id) && !memoryBlocked(store, item))
		: recallPool(store, selection.query, search, view, relevant)
	if (currentKey && directRecall(eligible, currentKey, false).ambiguous) return {text: "", ids: [], ambiguous: true}
	const byId = new Map(eligible.map(item => [item.id, item]))
	const items: MemoryItem[] = []
	for (const {item} of selection.ranked.slice(0, selection.limit)) {
		const current = byId.get(item.id)
		if (!current || decisionVersion(current) !== selection.versions.get(item.id)) continue
		const rendered = current.invalidAt ? {...current, content: `${current.content}（已作废的旧说法，仅供历史回顾）`} : current
		if (buildMemoryBlock([...items, rendered], selection.limit).length <= maxChars) items.push(rendered)
	}
	const exact = items[0]?.id === selection.exactId && items[0]
	return {text: buildMemoryBlock(items, selection.limit), ids: items.map(m => m.id),
		sourceIds: items.flatMap(item => (item.sourceMessages ?? []).map(source => source.id)),
		...(exact ? {exactText: buildMemoryBlock([exact]), otherText: buildMemoryBlock(items.slice(1))} : {})}
}
export const recordRecallExposure = (selection: MemoryRecall, sentIds: readonly string[], goalIncluded = false): void => {
	if (!diagEnabled()) return
	const ids = new Set(sentIds)
	const ranked = selection.ranked.filter(r => ids.has(r.item.id))
	diagInject(selection.source, selection.query, selection.limit, ranked, selection.considered,
		selection.matched, selection.note, selection.metrics, goalIncluded)
}

/** 只强化已正常完成的真实回复；开场仍不强化。 */
export const reinforceRecall = (selection: MemoryRecall, requestId: string, sentIds: readonly string[], issuedAt = Date.now()): void => {
	if (!sentIds.length || selection.source === "opening") return
	const store = syncMemoryFromDisk()
	if (generationOf(store) !== selection.generation || unreadableFiles.has(FILE)) return
	const ids = new Set(sentIds)
	let reinforced = false
	store.memories = store.memories.map(m => {
		if (!ids.has(m.id) || decisionVersion(m) !== selection.versions.get(m.id) || memoryBlocked(store, m)) return m
		const recallReceipts = appendRecallReceipt(m.recallReceipts, requestId, issuedAt)
		if (!recallReceipts) return m
		reinforced = true
		return {...m, recallReceipts, lastAccessedAt: Date.now(), accessCount: m.accessCount + 1}
	})
	if (reinforced) { persist(); void flushMemoryPersist() }
}
/** 字符串接口兼容旧调用方，保持只读。 */
export const recallForQuery = (query: string): string => materializeRecall(selectRecall(query)).text

/**
 * LLM 语义召回 (①): 用 LLM 判断真正相关的记忆, 解决关键词字面匹配抓不到
 * 同义/指代的问题. 带降级: LLM 不可用/失败/超时 → 回落关键词召回, 不影响使用.
 *
 * 由于是异步, 由调用方在「发送前」await (主 App / 悬浮窗各有一处);
 * 可加开关, 关闭时直接走 recallForQuery.
 *
 * @param query 当前用户消息
 * @param llmCall (prompt) => Promise<string> 返回 LLM 文本 (通常是 JSON)
 * @param topK 最多注入几条 (LLM 命中 + 关键词兜底合并后取前 topK)
 * @returns 注入上下文的 system 块 (空串 = 无)
 */
export const selectRecallSmart = async (
	query: string,
	llmCall: (prompt: string) => Promise<string>,
	topK = MEMORY_BLOCK_LIMIT,
	recent: readonly RecallTurn[] = [],
	onCandidates?: (data: Pick<RecallMetrics, "candidates" | "channels" | "contextTurns">) => void,
): Promise<MemoryRecall> => {
	const start = performance.now()
	const {selection: fallback, searchable: all} = rankRecall(query, recent)
	const effectiveLimit = Math.max(0, Math.min(topK, MEMORY_BLOCK_LIMIT))
	const bounded = {...fallback, limit: effectiveLimit, ranked: fallback.ranked.slice(0, effectiveLimit)}
	if (!effectiveLimit || fallback.historical || fallback.ambiguous || fallback.metrics?.outcome === "unresolved") return bounded
	const search = fallback.searchQuery ?? query
	// 单值字段独立保位，同一事实的其他表述也不进入精排。
	if (!all.length) return bounded.ranked.length ? bounded : {...bounded, metrics: {...fallback.metrics!, outcome: "no-candidates"}}
	const candidate = smartCandidates(all, search,
		fallback.ranked.filter(hit => hit.item.id !== fallback.exactId).map(hit => hit.item))
	const pre = candidate.items
	onCandidates?.({candidates: pre.length, channels: candidate.channels, contextTurns: fallback.metrics?.contextTurns ?? 0})
	const versions = recallVersions(pre.map(item => ({item})))
	let picked: MemoryItem[] = []
	let llmOk = false // LLM 成功返回 (即使无命中)
	let outcome: RecallMetrics["outcome"] = "parse-error"
	// 1) LLM 判断 (候选过多时先按关键词粗筛到 Top 20, 控制 prompt 长度)
	//    带超时: LLM 慢/挂起时 3s 后放弃 → 走关键词降级, 避免对话卡死
	try {
		if (pre.length) {
			const promptQuery = search === query ? query : `${query}\n【最近用户发言提供的指代线索，仅用于理解当前问题】\n${search}`
			const raw = await withTimeout(llmCall(buildLlmRelevancePrompt(promptQuery, pre.map(m => ({id: m.id, content: m.content})))), LLM_TIMEOUT_MS)
			const valid = new Set(pre.map(m => m.id))
			const parsed = parseLlmRelevanceResult(raw, valid)
			llmOk = parsed.ok
			outcome = parsed.ok ? parsed.ids.length ? "success" : "empty" : "parse-error"
			const llmIds = parsed.ids
			// 保持 LLM 输出顺序, 只取有效的
			picked = llmIds.map(id => all.find(m => m.id === id)).filter((m): m is MemoryItem => !!m)
		}
	} catch (error) {
		outcome = error instanceof Error && error.message === "timeout" ? "inner-timeout" :
			error instanceof Error && error.name === "AbortError" ? "cancelled" : "network-error"
	}
	// A valid empty selection stays empty; only failures use lexical fallback.
	const exact = fallback.ranked.find(hit => hit.item.id === fallback.exactId)
	picked = (exact ? [exact.item, ...picked] : picked).slice(0, effectiveLimit)
	// A3: 得分的计算必须在**强化之前**做 —— 那才是"被选中时的依据";
	// 先 +1 再算, 记录里显示的分数与当时的决策就不是一回事了。
	const scoreTokens = tokenize(query)
	const rankedSmart = picked.map(item => ({item, score: scoreMemory(scoreTokens, item, Date.now())}))
	const sourceSmart: MemInjectSource = llmOk ? "smart-llm" : "smart-fallback"
	const metrics: RecallMetrics = {elapsedMs: performance.now() - start, outcome, candidates: pre.length,
		channels: candidate.channels, contextTurns: fallback.metrics?.contextTurns ?? 0, selected: llmOk ? picked.length : Math.min(fallback.ranked.length, effectiveLimit)}
	if (!llmOk) return {...bounded, metrics,
		source: "smart-fallback", note: `AI 召回降级：${outcome}`}
	return {...fallback, limit: effectiveLimit, ranked: rankedSmart, source: sourceSmart,
		versions: new Map([...versions, ...fallback.versions]),
		metrics, matched: picked.length, note: picked.length ? "" : "AI 判定没有相关记忆"}
}
export const recallForQuerySmart = async (query: string, llmCall: (prompt: string) => Promise<string>, topK = MEMORY_BLOCK_LIMIT): Promise<string> =>
	materializeRecall(await selectRecallSmart(query, llmCall, topK)).text

/** 开场注入的条数上限（**语音会话开始**这类"没有当前提问"的场合用） */
const OPENING_LIMIT = 8

/**
 * **开场记忆块**：给"没有当前提问"的场合用（语音会话开始、悬浮窗开场…）。
 *
 * ## 为什么不能直接 `recallForQuery("")`
 * 关键词召回把**词面重叠当作必要条件**（`recallMemories` 里 tokens 为空直接返回空），
 * 所以空查询**必然**召回不到任何东西 ⇒ 语音里她连"主人叫什么"都不知道。
 * 实机（2026-09-26 报告）更直接：`toolCalls: 0` —— 连 `recall_memory` 都没被调用过，
 * 等于语音全程**零记忆**（而她照样一本正经地回答）。
 *
 * ## 选谁
 * ① 有当前话题（最近一句话）⇒ 先按它召回（**不强化**，见下）；
 * ② 再补"身份/核心"记忆（`tags` 含 identity/explicit，或 `type=core`，或 importance ≥ 0.8）——
 *    称呼、名字、喜好这类"开场就该知道"的东西。
 *
 * ## 为什么不更新 `accessCount`
 * 开场注入每次会话都会发生；如果算强化，同一批高分记忆会被反复加分、永远霸榜（价值评分灌水），
 * 真正"这次被问到"的记忆反而挤不进来。⇒ 开场块**只读**，强化留给真正的按需召回。
 */
export const selectOpeningRecall = (query = "", limit = OPENING_LIMIT): MemoryRecall => {
	const store = syncMemoryFromDisk()
	const picked: MemoryItem[] = []
	/** A3: 与 picked 一一对应的"选择依据" —— 召回路 = 相关性得分, 身份保底路 = 重要度 */
	const ranked: {item: MemoryItem; score: number}[] = []
	const seen = new Set<string>()
	const push = (it: MemoryItem | undefined, score: number): void => {
		if (it && it.content && !seen.has(it.id)) { seen.add(it.id); picked.push(it); ranked.push({item: it, score}) }
	}
	const q = (query ?? "").trim()
	const view = chatView(store, [])
	const live = store.memories.filter(item => isActiveMemory(item) && view.eligible(item) && !item.deletedAt &&
		!store.tombstones?.some(t => t.id === item.id) && !memoryBlocked(store, item))
	if (q) {
		// A2: 注入侧多样性配额 (与 recallForQuery 同一规则, 只影响注入不影响写入)
		const tokens = tokenize(q)
		const now = Date.now()
		for (const it of recallMemories(live, q, limit, true, view.eligible).hits) push(it, scoreMemory(tokens, it, now))
	}
	// 只从**有效**记忆里挑: 作废条 (被改口纠正取代) 若不滤掉, 会在这里被当成
	// "importance ≥ 0.8 的身份记忆" 注入语音开场 —— 名字/身份恰恰最容易走到作废那条路
	const byValue = live
		.sort((a, b) => (b.importance - a.importance) || (b.createdAt - a.createdAt))
	for (const it of byValue) {
		if (picked.length >= limit) break
		const t = it.tags ?? []
		const identity = t.includes("identity") || t.includes("explicit")
		if (it.type === "core" || identity || it.importance >= 0.8) push(it, it.importance)
	}
	// A3: 开场注入以往完全不可见 —— 而"开场她到底知不知道我是谁"恰恰是这个函数存在的理由
	const considered = store.memories.filter(isActiveMemory).length
	return {query: q, generation: generationOf(store), limit, ranked, versions: recallVersions(ranked), considered, matched: picked.length,
		source: "opening", note: "开场注入：只读不强化"}
}
export const openingMemoryBlock = (query = "", limit = OPENING_LIMIT): string =>
	materializeRecall(selectOpeningRecall(query, limit)).text

/**
 * 读取当前可注入的历史总结块 (空串 = 无)
 */
export const summaryContext = (timeAware = false, historical = false, recent: readonly EvidenceMessage[] = []) => {
	const store = syncMemoryFromDisk()
	return renderSummaries(store, chatView(store, recent), timeAware, historical)
}
const renderSummaries = (store: MemoryStoreData, view: TemporaryView, timeAware: boolean, historical: boolean) => {
	const usable = (list: MemorySummary[]): MemorySummary[] => list
		.map(s => filteredSummary(store, s, historical)).map(s => s && view.summary(s)).filter((s): s is MemorySummary => !!s)
	return renderSummaryBlock(usable(store.summaries), {metas: usable(store.meta ?? []), timeAware})
}
export const summaryBlock = (timeAware = false, historical = false): string => summaryContext(timeAware, historical).text

/**
 * 剥离 LLM 摘要末尾的「记忆要点」段 (⑩ 回流用).
 * LLM 不按格式输出/无要点段时安全降级: 整段当摘要, 要点为空.
 */
const splitSummaryKeys = (text: string): {summaryText: string; keyFacts: string[]} => {
	const m = text.match(/\n\s*\**【?记忆要点】?\**[:：]?\s*/)
	if (!m || m.index === undefined) return {summaryText: text, keyFacts: []}
	const summaryText = text.slice(0, m.index).trim()
	const keysText = text.slice(m.index + m[0].length)
	const facts: string[] = []
	for (const part of keysText.split(/\n+|；|;/)) {
		const f = part.replace(/^[\s\-*·•\d.、]+/, "").replace(/[。！？!?…]+$/, "").trim()
		if (!f || f.length > 80) continue
		// "无/没有" 等占位: 整段剥离, 不回流
		if (/^(无|没有|暂无|略|空|none|n\/a|无新增|没有新增)/i.test(f)) {
			return {summaryText: summaryText || text, keyFacts: []}
		}
		facts.push(f)
		if (facts.length >= 5) break
	}
	if (!facts.length) return {summaryText: summaryText || text, keyFacts: []}
	return {summaryText: summaryText || text, keyFacts: facts}
}

/**
 * 喂给摘要提示词的「已经记住的内容」(去重方案 ④, 2026-09-28)。
 *
 * 为什么要做: 实测确认摘要提示词里**完全没有**库里已有的记忆 ⇒ 模型是蒙着眼睛提取的,
 * 同一件事换个说法就会被再记一遍 (实机: 「我（小桧）想买鸡蛋」与「我想买鸡蛋」并存)。
 * 事后判重靠字符串比较抓不住近义措辞, 所以从源头让模型自己避开最省事 (零额外调用)。
 *
 * 有界: 条数 ≤40、单条 ≤24 字、总共 ≤900 字 (重要度优先) —— 提示词不能因此无限膨胀。
 * 只喂**生效中**的条目 (作废说法不该被"避免重复", 它本来就要被新说法取代)。
 */
const KNOWN_MEMORY_LIMIT = 40
const KNOWN_MEMORY_ITEM_CHARS = 24
const KNOWN_MEMORY_TOTAL_CHARS = 900
const knownMemoryList = (store: MemoryStoreData): string[] => {
	const items = store.memories
		.filter(isActiveMemory)
		.filter(m => !!m.content && !temporaryPeriod(m.content) && !memoryBlocked(store, m))
		.sort((a, b) => (b.importance - a.importance) || (b.createdAt - a.createdAt))
		.slice(0, KNOWN_MEMORY_LIMIT)
	const out: string[] = []
	let total = 0
	for (const m of items) {
		const t = m.content.length > KNOWN_MEMORY_ITEM_CHARS
			? `${m.content.slice(0, KNOWN_MEMORY_ITEM_CHARS)}…`
			: m.content
		if (total + t.length > KNOWN_MEMORY_TOTAL_CHARS) break
		total += t.length
		out.push(t)
	}
	return out
}

/* ---------------- 整理优化: 记忆口味自学习 (2026-09-28) ----------------
 * 用户的想法: 记忆库给一个「整理优化」按钮 + 「自动优化」开关（默认关），
 * 每隔若干条入库就把库里已有记忆提炼成**示例**，写进整理提示词当 few-shot。
 *
 * 正例来自生效记忆；反例须显式标记，普通删除/收起不代表不该记这一类。
 * 不额外调用模型，示例只供整理阶段使用。
 * 为什么默认关: 早期库里若还堆着垃圾，例子会把垃圾风味固化 ⇒ 首次使用要提示主人先自己过一遍。
 */
/** 生效记忆少于这个数不生成示例 (样本太小, 学出来的口味没意义) */
const EXAMPLE_COLD_START = 12
/** 生效条数比上次生成时多这么多条 → 值得重建 (自动模式) */
const EXAMPLE_REBUILD_AFTER = 20
/** 示例条数与体积上限 (提示词不能因此膨胀) */
const EXAMPLE_POS_MAX = 8
const EXAMPLE_NEG_MAX = 4
const EXAMPLE_ITEM_CHARS = 24
const EXAMPLE_TOTAL_CHARS = 400

export interface MemoryExamples {
	policyVersion?: number
	builtAt: number
	basedOn: number
	pos: string[]
	neg: string[]
}

const clipExample = (s: string): string => {
	const t = String(s ?? "").replace(/\s+/g, " ").trim()
	return t.length > EXAMPLE_ITEM_CHARS ? `${t.slice(0, EXAMPLE_ITEM_CHARS)}…` : t
}

/** 正例候选: 生效中、非目标、event 只要够重要；按重要度 + 被召回次数排序 */
const pickExamplePos = (store: MemoryStoreData): string[] => {
	const items = store.memories
		.filter(isActiveMemory)
		.filter(m => !!m.content && !temporaryPeriod(m.content) && !(m.tags ?? []).includes("goal"))
		.filter(m => m.type !== "event" || m.importance >= 0.7)
		.sort((a, b) => (b.importance - a.importance) || (b.accessCount - a.accessCount) || (b.createdAt - a.createdAt))
	const out: string[] = []
	const seen = new Set<string>()
	for (const m of items) {
		if (out.length >= EXAMPLE_POS_MAX) break
		const t = clipExample(m.content)
		const key = normalizeForCompare(t)
		if (!t || !key || seen.has(key)) continue
		seen.add(key)
		out.push(t)
	}
	return out
}

/** 反例候选：回收站内显式标记为反例的内容，最近的优先。 */
const pickExampleNeg = (store: MemoryStoreData): string[] => {
	// 删除可能表示重复、过时或隐私，不能推断为「这类不该记」。只保留未来明确标记的反例。
	const bin = [...(store.deletedBin ?? [])].filter(m => (m.tags ?? []).includes("negative-example"))
		.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
	const out: string[] = []
	const seen = new Set<string>()
	for (const m of bin) {
		if (out.length >= EXAMPLE_NEG_MAX) break
		const t = clipExample(m.content)
		const key = normalizeForCompare(t)
		if (!t || !key || seen.has(key)) continue
		seen.add(key)
		out.push(t)
	}
	return out
}

/** 当前示例集 (没生成过返回 null) */
export const getMemoryExamples = (): MemoryExamples | null => {
	const e = load().exampleSet
	return e && (e.pos?.length || e.neg?.length) ? e : null
}

/**
 * 重建示例集 (「立即优化」按钮 / 自动模式触发)。
 * 冷启动保护: 生效记忆 < `EXAMPLE_COLD_START` 条 → 不生成 (返回 false)。
 * 没有显式标记的反例时只生成正例。
 */
export const rebuildMemoryExamples = (): boolean => {
	const store = load()
	const active = store.memories.filter(isActiveMemory)
	if (active.length < EXAMPLE_COLD_START) {
		console.log(`[mem] 记忆太少 (${active.length} < ${EXAMPLE_COLD_START}), 先不生成示例`)
		return false
	}
	const pos = pickExamplePos(store)
	const neg = pickExampleNeg(store)
	// 总字数上限: 先保正例, 再按剩余预算放反例
	let used = pos.reduce((n, s) => n + s.length, 0)
	const negFit = neg.filter(s => {
		if (used + s.length > EXAMPLE_TOTAL_CHARS) return false
		used += s.length
		return true
	})
	store.exampleSet = {policyVersion: 2, builtAt: Date.now(), basedOn: active.length, pos, neg: negFit}
	persist()
	console.log(`[mem] 示例已重建: 正例 ${pos.length} 条 / 反例 ${negFit.length} 条`)
	return true
}

/** 该不该自动重建 (生效条数比上次生成时多了 ≥20 条) */
export const shouldRebuildMemoryExamples = (): boolean => {
	const store = load()
	const active = store.memories.filter(isActiveMemory).length
	if (active < EXAMPLE_COLD_START) return false
	const e = store.exampleSet
	if (!e) return true
	return active - (e.basedOn ?? 0) >= EXAMPLE_REBUILD_AFTER
}

/** 清除示例 (回到"只用提示词默认规则") */
export const clearMemoryExamples = (): void => {
	const store = load()
	if (!store.exampleSet) return
	store.exampleSet = undefined
	// 清除也是"本地的显式决定": 磁盘上那份还没更新的示例集不许在落盘合并时把它带回来 (T34-M6 实测踩到)
	examplesCleared = true
	persist()
}

/** 写库结果为 0 的常量 (诊断日志用; 单独定义避免每次拼一个新对象) */
const NO_WRITE = {added: 0, updated: 0, invalidated: 0, intra: 0, expired: 0, lowvalue: 0, revived: 0}

/** 诊断日志 (P1): 库状态快照 —— 「距 MAX_MEMORIES 上限还有多远」看这里的 total/active */
const diagLibSnapshot = (store: MemoryStoreData): {active: number; faded: number; invalid: number; total: number; blocks: number} => ({
	active: store.memories.filter(isActiveMemory).length,
	faded: store.memories.filter(m => !!m.fadedAt && !m.invalidAt).length,
	invalid: store.memories.filter(m => !!m.invalidAt).length,
	total: store.memories.length,
	blocks: (store.blocks ?? []).length,
})

/**
 * 检查是否需要生成摘要: 当未摘要消息数超过阈值时, 用传入的 LLM 回调压缩旧对话.
 *
 * 只摘要「上次摘要之后新增的区间」, 且单次最多 MAX_SUMMARIZE_BATCH 条,
 * 避免提示词随历史无限膨胀 / 重复压缩旧内容.
 *
 * 附带三件事:
 * - ⑩ 一次调用产出**摘要 + 记忆块** (P2 起为记忆的主生产通道): 摘要只存纯叙述, 记忆块
 *   (===MEM=== 后的 JSON) 转成条目入库并挂进一个块; JSON 解析失败则降级走原有
 *   「记忆要点」文本通道 (规则提取), 两条通道都空时把要点附在摘要尾部;
 * - ⑧ 历史总结超过 MAX_SUMMARIES 条时丢弃最旧的;
 * - ⑪ 历史被裁剪后游标自愈 (否则下次摘要可能永久不触发).
 *
 * @param messages 全部历史消息 (最新在最后)
 * @param summarizeCall (prompt) => Promise<string> 摘要文本
 * @returns 是否本次生成了摘要
 */
export const summarizeIfNeeded = async (
	messages: EvidenceMessage[],
	summarizeCall: (prompt: string, sourceAvailable?: () => boolean) => Promise<string>,
	/**
	 * 是否在同一次调用里产出**记忆块** (默认 true)。
	 * 传 false = 设置里关掉了「用 AI 提取与整理记忆」: 提示词退回文本式「记忆要点」,
	 * 条目只由免费的关键词规则通道提取 (与重构前"关掉 AI 仍靠规则记住"的契约一致)。
	 */
	withMemoryBlock = true,
	/**
	 * true = 手动「立即整理」(记忆库按钮): **不等**攒够 SUMMARIZE_THRESHOLD 条, 有多少整理多少。
	 * 自动整理仍按阈值走 (省调用); 手动入口是给"想马上固化"的用户用的。
	 */
	force = false,
	retryBatchKey?: string,
	readCurrentMessages?: () => readonly EvidenceMessage[],
): Promise<boolean> => {
	const store = syncMemoryFromDisk()
	const trimmedBefore = historyTrimCount(store)
	const total = messages.length
	const end = Math.max(0, total - RAW_WINDOW)
	const contiguousStart = resumeIndex(store, messages, trimmedBefore)
	const coverage = scanOrganizeBatches(messages, contiguousStart, end, store.organizeBatches)
	const retry = retryBatchKey ? coverage.deferred.find(batch => batch.key === retryBatchKey) :
		force && coverage.next >= end ? coverage.deferred[0] : undefined
	if (retryBatchKey && !retry) {
		noteOrganize(false, "待重试的原对话已变化，请刷新后重试")
		return false
	}
	const start = retry?.start ?? coverage.next
	const pending = end - start
	if (pending <= 0) {
		// 无待压缩区间, 直接返回。
		// 【曾经的 bug】这里曾把游标"收回上限" `= min(游标, total - RAW_WINDOW)`。
		// 但裁剪是从**前面**删消息, 保留的都是**已摘要**的 —— 裁剪后 total 变小,
		// 这个上限也跟着变小, 于是把游标**往回缩**, 制造出"这些已摘要消息还没总结"
		// 的假象: 下一轮从极小值重新总结近端消息, 生成同一个区间 id 被去重, 游标
		// 每次只前进固定一点, 摘要器卡在同 20 条上无限打转, 新消息永不入库。
		// 裁剪计数随聊天日志原子落盘，恢复时按日志换算游标。
		return false
	}
	if (!force && pending < SUMMARIZE_THRESHOLD) return false
	// 双实例游标同步 (即将总结前才读盘, 平时零开销): 若磁盘上另一实例的游标已
	// 前进到我们之后, 说明对方已总结过这些消息 → 合并后重新判定, 避免从旧位置
	// 重复总结同一区间、或游标倒退覆盖对方的进度.
	const diskRaw = readFile(FILE)
	const disk = tryParse(diskRaw)
	if (disk && disk.summarizedMsgCount > store.summarizedMsgCount) {
		adoptFromDisk(disk)
		return summarizeIfNeeded(messages, summarizeCall, withMemoryBlock, force, retryBatchKey, readCurrentMessages)
	}
	// 只取新增区间里最旧的 MAX_SUMMARIZE_BATCH 条 (按时间正序)
	const checkpoint = retry ?? coverage.active
	let batch = checkpoint?.count ?? Math.min(pending, MAX_SUMMARIZE_BATCH)
	let chars = 0
	for (let i = 0; i < batch; i++) {
		chars += messages[start + i]!.content.length
		if (chars > 9000 && i > 0 && !checkpoint) { batch = i; break }
	}
	const newer = messages.slice(start, start + batch)
	const batchId = summaryIdFor(newer, start)
	const batchRef = identifyOrganizeBatch(newer)
	const legacyKey = identifyOrganizeBatch(newer, true).key
	const attemptForBatch = () => {
		const attempt = store.organizeRetry
		return attempt && (attempt.key === batchRef.key || (attempt.id === batchId.split("~")[0] &&
			(!attempt.key || attempt.key === legacyKey))) ? attempt : undefined
	}
	const previousAttempt = attemptForBatch()
	const summaryDone = checkpoint?.summaryDone === true && store.summaries.some(summary =>
		summary.id === batchId && !summary.partial && !store.suppressedSummaryIds?.includes(summary.id) &&
		!summaryEvidenceBlocked(store, summary.evidence, true, false))
	const memoryDone = checkpoint?.memoryDone === true
	const checkpointCurrent = (): boolean => {
		const current = store.organizeBatches?.find(part => part.key === batchRef.key || part.key === checkpoint?.key)
		return !current?.completed && !!current?.summaryDone === !!checkpoint?.summaryDone &&
			!!current?.memoryDone === !!checkpoint?.memoryDone && current?.deferred === checkpoint?.deferred
	}
	const saveCheckpoint = (deferred: boolean, savedSummary = summaryDone, savedMemory = memoryDone): void => {
		store.organizeBatches = mergeOrganizeBatches(store.organizeBatches, [{
			...batchRef, completed: false, deferred, summaryDone: savedSummary, memoryDone: savedMemory,
		}])
	}
	if (!retry && previousAttempt && !previousAttempt.ok && previousAttempt.attempts >= 3) {
		// Upgrade a batch blocked by the old version without sending it to the model a fourth time.
		saveCheckpoint(true)
		store.organizeRetry = {...previousAttempt, key: batchRef.key}
		persist()
		noteOrganize(false, "这一批已移到待重试，原文已保留")
		return (!force || pending > batch) && summarizeIfNeeded(messages, summarizeCall, withMemoryBlock, force, undefined, readCurrentMessages)
	}
	const recordAttempt = (ok: boolean): boolean => {
		if (retry) return false
		const attempts = (attemptForBatch()?.attempts ?? 0) + 1
		store.organizeRetry = {id: batchId, key: batchRef.key, attempts,
			at: Math.max(Date.now(), (store.organizeRetry?.at ?? 0) + 1), ok}
		return !ok && attempts >= 3
	}
	const pieces: typeof newer[] = newer.length === 1 && newer[0]!.content.length > 9000
		? Array.from({length: Math.ceil(newer[0]!.content.length / 9000)}, (_, i) => [{...newer[0]!, content: newer[0]!.content.slice(i * 9000, (i + 1) * 9000)}]) : [newer]
	if (pieces.length > 8) { noteOrganize(false, "单条消息过长，原文保留，请分段整理"); return false }
	const eligible = new Set(filterMemoryMessages(store, newer))
	const sources = pieces.map(piece => piece.map((msg, index) => eligible.has(newer[index]!) ? summarySource(store, msg) : null))
	const wantsMemory = withMemoryBlock && !memoryDone
	const known = wantsMemory ? knownMemoryList(store) : []
	const auxiliary = wantsMemory ? JSON.stringify([known, store.exampleSet]) : undefined
	const prompts = summaryDone && !wantsMemory ? [] : sources.map(source =>
		memoryDone ? buildSummaryRewritePrompt(source) :
			buildSummaryPrompt(source, wantsMemory, known, wantsMemory ? store.exampleSet : null, summaryDone))
	const prompt = prompts[0] ?? ""
	const generation = generationOf(store)
	const cursorBefore = store.summarizedMsgCount
	const snapshotCurrent = (): boolean => {
		if (generationOf(syncMemoryFromDisk()) !== generation || cache !== store || unreadableFiles.has(FILE) ||
			store.summarizedMsgCount !== cursorBefore || historyTrimCount(store) !== trimmedBefore || !checkpointCurrent()) return false
		try {
			const live = readCurrentMessages?.() ?? messages
			return identifyOrganizeBatch(live.slice(start, start + batch)).key === batchRef.key
		} catch { return false }
	}
	const currentSources = () => {
		const eligibleNow = new Set(filterMemoryMessages(store, newer))
		return sources.map(piece => piece.map((message, index) =>
			message && eligibleNow.has(newer[index]!) && deletedTextUnchanged(store, message.content) ? message : null))
	}
	const partAvailable = (index: number): boolean => {
		if (!snapshotCurrent()) return false
		if (wantsMemory && JSON.stringify([knownMemoryList(store), store.exampleSet]) !== auxiliary) return false
		const live = currentSources()[index]!
		return sources[index]!.every((source, i) => source === null || live[i] === source)
	}
	const outputs: string[] = []
	let callFailure: {error: unknown} | undefined
	for (const [index, part] of prompts.entries()) {
		try {
			outputs.push((await summarizeCall(part, () => partAvailable(index))).trim())
		} catch (error) {
			callFailure ??= {error}
			outputs.push("")
		}
		if (!snapshotCurrent()) return false
	}
	let content = outputs.join("\n")
	if (!snapshotCurrent()) return false
	const parsedParts = outputs.map(raw => {
		const parsed = parseStructuredSummary(raw) ?? parseBlockOutput(raw)
		if (summaryDone && parsed.status === "missing" && /^\s*(?:```(?:json)?\s*)?\{/.test(raw)) {
			return parseBlockOutput(MEM_SENTINEL + raw)
		}
		return parsed
	})
	const sections = parsedParts.map(part => splitSummaryKeys(part.summaryText))
	if (summaryDone && !withMemoryBlock && !memoryDone) {
		// The setting changed after the summary was accepted. Use the rule channel on the same evidence.
		sections.push(...sources.map(source => ({summaryText: "", keyFacts: source.flatMap(message =>
			message?.role === "user" ? [message.content] : [])})))
	}

	let available = currentSources()
	let validated = summaryDone ? [] : sections.map((section, index) => validateSummary(section.summaryText, available[index]!))
	const retryIndex = validated.findIndex(part => part === "format" || part === "conflict")
	let retried = false
	// Manual recovery makes at most one extra request. Leave automatic calls on the original path.
	if (force && retryIndex >= 0 && validated.filter(part => typeof part === "string").length === 1) {
		const offered = available[retryIndex]!
		const stillOffered = (current: readonly (EvidenceMessage | null)[]): boolean =>
			offered.every((message, index) => !message || current[index] === message)
		const sourceAvailable = (): boolean => snapshotCurrent() && !unreadableFiles.has(FILE) && stillOffered(currentSources()[retryIndex]!)
		if (offered.some(Boolean) && sourceAvailable()) {
			retried = true
			const original = parsedParts[retryIndex]!
			const includeMemory = wantsMemory && original.status !== "valid"
			try {
				const raw = await summarizeCall(buildSummaryRetryPrompt(offered, includeMemory), sourceAvailable)
				content += "\n" + raw
				const repaired = parseStructuredSummary(raw) ?? parseBlockOutput(raw)
				const section = splitSummaryKeys(repaired.summaryText)
				if (repaired.status === "valid") parsedParts[retryIndex] = repaired
				sections[retryIndex] = {...section, keyFacts: section.keyFacts.length ? section.keyFacts : sections[retryIndex]!.keyFacts}
			} catch {
				// Keep the initial failure reason if the fallback request could not complete.
			}
			if (!snapshotCurrent()) return false
			available = currentSources()
			validated = sections.map((section, index) => validateSummary(section.summaryText, available[index]!))
			if (unreadableFiles.has(FILE) || !stillOffered(available[retryIndex]!)) {
				validated[retryIndex] = "source"
			}
		}
	}
	if (unreadableFiles.has(FILE)) return false
	/* 诊断日志 (P1) 的公共字段: 提示词与原始输出 —— 开关关着时 recordOrganize 直接返回, 零开销 */
	const diagBase = {
		msgs: batch,
		startIndex: start,
		promptChars: prompt.length,
		prompt: prompt.slice(0, DIAG_PROMPT_MAX),
		rawChars: content.length,
		raw: content.slice(0, DIAG_RAW_MAX),
	}
	const summaries = validated.filter(part => typeof part !== "string")
	const evidence = combineSummaryEvidence(summaries.map(part => part.evidence))
	const storedText = [...new Set(summaries.map(part => part.text))].join("\n")
	const omitted = validated.includes("conflict") || summaries.some(part => part.omitted > 0)
	const failure = validated.find(part => typeof part === "string" && part !== "conflict") ??
		(!storedText ? "conflict" : summaryEvidenceBlocked(store, evidence, false, false) || !deletedTextUnchanged(store, storedText) ? "source" :
			storedText.length > MAX_SUMMARY_CHARS ? "length" : undefined)
	const range = rangeOfSummary(batchId)
	const fullSummaryAlreadyExists = omitted && store.summaries.some(summary => {
		if (summary.partial) return false
		const existingRange = rangeOfSummary(summary.id)
		return summary.id === batchId || (!!range && !!existingRange && summariesOverlap(range, existingRange))
	})
	const summarySaved = !summaryDone && !failure && !fullSummaryAlreadyExists
	const reason = failure ? {
		empty: content ? "模型未返回摘要正文" : "模型返回空，未生成摘要正文",
		format: "模型返回的摘要缺少可识别的引用标注",
		citation: "摘要的引用编号超出本批原消息范围",
		range: "摘要引用的编号顺序无效",
		source: "摘要引用的原消息已不可用",
		excerpt: "模型返回的是原话摘录，未生成摘要",
		conflict: "摘要中的说话人、日期或数字与引用不符",
		generic: "摘要只给出了泛泛的话题，缺少具体内容",
		length: "摘要超出行数或字数限制",
	}[failure] : omitted ? "部分摘要细节无法核对" : ""
	const topic = (summarySaved || summaryDone) && !omitted ? parsedParts.map(p => p.topic).filter(Boolean).join("、").slice(0, 16) : ""
	const keyFacts = sections.flatMap(section => section.keyFacts)
	// Ground each output in its own request. For a split message, ranges still refer to the full original.
	const sourcesForPart = (part: number) => available[part]!.flatMap((source, index) =>
		source && source.content === pieces[part]![index]!.content ? [newer[index]!] : [])
	const windowForPart = (part: number) => pieces.length > 1 ? {start: part * 9000, end: (part + 1) * 9000} : undefined
	// ⑩ 摘要/记忆块两段式解析 (P2): 摘要本体只存纯叙述 (注入上下文干净), 记忆块进结构化记忆
	// 条目来源: ① 记忆块 JSON (主通道) → ② 「记忆要点」文本 (降级通道, 兼容旧格式/模型不听话)
	const blockItems = wantsMemory ? parsedParts.flatMap(p => p.items) : []
	// **写入门槛 (S2)**: 提示词之外的确定性兜底 —— 一次性事件/低重要度的"垃圾"不进长期记忆。
	// 它们不会被丢弃: 那段对话的摘要照旧写进历史总结 (叙事不丢), 只是不占长期记忆的位置。
	const worth = wantsMemory ? parsedParts.flatMap((p, part) => p.items
		.filter(isWorthRemembering).map(item => ({item, part}))) : []
	const gatedItems = blockItems.filter(it => !isWorthRemembering({type: it.type, importance: it.importance}))
	const gatedOut = gatedItems.length
	if (gatedOut > 0) console.log(`[mem] 写入门槛挡下 ${gatedOut} 条不重要内容 (只留在摘要里)`)
	const fresh: MemoryItem[] = []
	/** 被作废护栏挡下的内容 (诊断日志用: 模型又把被推翻的旧说法写回来了) */
	const deadLink: string[] = []
	let unsupported = false
	// When real-time extraction is off, keep these events verbatim from eligible user messages.
	// Never infer a shared experience from the assistant or from an unvalidated fragment.
	if (wantsMemory && pieces.length === 1 && parsedParts[0]?.status === "valid") {
		for (const source of sourcesForPart(0)) {
			if (source.role !== "user" || source.origin === "touch" || !source.id || !source.ts) continue
			for (const event of contextEvents(source.content)) {
				const grounded = evidenceForFact(event.content, [source])
				if (grounded) fresh.push({...event, ...grounded, sourceKind: "rule", sourceFromTs: newer[0]?.ts ?? 0})
			}
		}
	}
	if (worth.length) {
		for (const {item: it, part} of worth) {
			const grounded = evidenceForFact(it.content, sourcesForPart(part), windowForPart(part))
			if (grounded && isContextEvent(it.content)) continue
			if (!grounded) {
				deadLink.push(it.content)
				unsupported ||= !contentBlocked(store, it.content)
				continue
			}
			// 显式要求记住的给 core 类型 ⇒ decayDays=null (永不衰减), 与规则通道的 explicit 同效
			// A1: `kw` 必须**一起带过来** —— 少了它等于关键词/别名解析完就扔, A1 白做
			const m = makeMemoryItem({content: it.content, type: it.type, importance: it.importance, kw: it.kw, tags: ["llm"]})
			fresh.push({...m, ...grounded, sourceKind: "llm",
				sourceFromTs: newer[0]?.ts ?? 0})
		}
	} else if (!memoryDone && !blockItems.length && keyFacts.length) {
		for (const [part, section] of sections.entries()) {
			for (const it of section.keyFacts.flatMap(extractMemories)) {
				const grounded = evidenceForFact(it.content, sourcesForPart(part), windowForPart(part))
				if (!grounded) { deadLink.push(it.content); continue }
				fresh.push({...it, ...grounded, sourceKind: "rule", sourceFromTs: newer[0]?.ts ?? 0})
			}
		}
	}
	const extractionOk = memoryDone || !withMemoryBlock || (parsedParts.every(p => p.status === "valid") && !unsupported)
	/* 诊断日志 (P1): 本次写入结果与"走了哪条通道" */
	let write = {...NO_WRITE}
	let diagBlockId: string | null = null
	let diagNote = ""
	if (!blockItems.length) diagNote = fresh.length && wantsMemory ? "原话事件" : withMemoryBlock && extractionOk ? "合法空记忆块" : keyFacts.length
		? "记忆要点文本通道" : withMemoryBlock ? "记忆块 JSON 未解析出来且无要点" : "已生成摘要，无长期记忆要点"
	const writable = writableItems(store, fresh)
	for (const item of fresh) if (!writable.includes(item)) deadLink.push(item.content)
	fresh.splice(0, fresh.length, ...writable)
	if (worth.length && (summarySaved || summaryDone) && !omitted) {
		// 段内自相矛盾先按数组顺序定序作废 (模型没听话时的兜底, 见 invalidateIntraBatchReversals)
		const intra = invalidateIntraBatchReversals(fresh)
		// 主通道: 条目 + 块一起写 (块是本段对话的"组织方式", 条目仍是唯一事实来源)
		const block: MemoryBlock = {
			id: blockIdFor(newer, start),
			fromUtcOffsetMinutes: newer[0]?.utcOffsetMinutes,
			fromTs: newer[0]?.ts ?? 0,
			toTs: newer[newer.length - 1]?.ts ?? 0,
			msgCount: batch,
			topic,
			summary: summaryDone ? store.summaries.find(summary => summary.id === batchId)?.content ?? "" : storedText,
			evidence: summaryDone ? store.summaries.find(summary => summary.id === batchId)?.evidence : evidence,
			createdAt: Date.now(),
			itemIds: [],
		}
		const wres = writeBlock(store, block, fresh)
		write = {added: wres.added, updated: wres.updated, invalidated: wres.invalidated, intra,
			expired: wres.expired, lowvalue: wres.lowvalue, revived: wres.revived}
		diagBlockId = block.id
		if (!fresh.length) {
			// 状态护栏拒绝的候选不能再附回摘要。
			diagNote = "候选全被状态护栏挡下"
		} else {
			console.log(`[mem] 记忆块已写入 ${block.id}: ${worth.length} 条候选 → 新增 ${wres.added} / 升级 ${wres.updated} / 作废 ${wres.invalidated + intra}`)
		}
	} else if (fresh.length) {
		const intra = worth.length ? invalidateIntraBatchReversals(fresh) : 0
		const mres = applyMerge(store, fresh)
		write = {added: mres.added, updated: mres.updated, invalidated: mres.invalidated, intra,
			expired: mres.expired, lowvalue: mres.lowvalue, revived: mres.revived}
	}
	// 摘要 id 用**消息时间戳**区间指纹: 双实例对同一区间并发总结时产出相同 id,
	// 落盘合并按 id 去重只留一份。注意不能用下标 —— 自动裁剪会重排下标, 导致
	// 每轮算出同一个 id 而被去重丢掉 (见 summaryIdFor 注释)
	const newId = batchId
	// 区间重叠去重: 主界面与悬浮窗的消息列表可能差 1 (主界面裁剪后会插占位 system),
	// 于是同一段对话被算成 sum-2-26 与 sum-3-27 两条, id 不同去重不掉。
	// 这里按区间重叠判定, 命中就**用新的替换旧的**, 而不是并存两份。
	if (summarySaved) {
		replaceOverlappingSummary(store, newId)
		store.summaries.push({...makeSummary(storedText, batch, newId, messageTimeRange(newer)), evidence,
			...(omitted ? {partial: true as const} : {})})
		// The narrative can still contain a blocked candidate even when it was rejected for memory.
		for (const candidate of blockItems) {
			if (contentBlocked(store, candidate.content)) suppressRelatedSummaries(store, makeMemoryItem(candidate))
		}
		trimSummariesToMax()
	}
	// 取 max: await 摘要期间另一实例的游标可能已随磁盘合并进来, 别倒退覆盖。
	// 累计口径 = 已裁剪条数 + 数组内下标 + 本批条数 (裁剪过的历史不在数组里, 必须加回来)
	const summaryComplete = summaryDone || (summarySaved && !omitted)
	const completed = summaryComplete && extractionOk
	const movedToRetry = recordAttempt(completed)
	if (!completed && (movedToRetry || summaryComplete || (withMemoryBlock && extractionOk))) {
		saveCheckpoint(!!retry || movedToRetry, summaryComplete, withMemoryBlock && extractionOk)
	}
	if (completed) {
		const settled = mergeOrganizeBatches(store.organizeBatches, [
			{...(checkpoint ?? batchRef), completed: true},
			{...batchRef, completed: true},
		])
		const after = scanOrganizeBatches(messages, contiguousStart, end, settled)
		// Normal contiguous batches need no ledger entry. Out-of-order successes and retries must survive reloads.
		if (checkpoint || start !== contiguousStart) store.organizeBatches = settled
		store.summarizedMsgCount = Math.max(store.summarizedMsgCount, trimmedBefore + after.completedEnd)
	}
	const progress = [
		summaryDone || summarySaved ? omitted ? "已保存可核对的摘要" : "已保存摘要" : "",
		write.added || write.updated ? `已保存 ${write.added + write.updated} 条长期记忆` : "",
	].filter(Boolean)
	const resultNote = completed ? diagNote :
		(progress.length ? `部分完成：${progress.join("，")}。` : retried ? "重试后仍未完成：" : movedToRetry ? "未完成：" : "") +
		(callFailure ? `调用失败: ${callFailure.error instanceof Error ? callFailure.error.message : String(callFailure.error)}`.slice(0, 120) :
			(summaryDone ? "" : reason) || "长期记忆整理结果无效") + (movedToRetry ? "，聊天原文已保留，这一批已移到待重试" : "，聊天原文已保留")
	/* 诊断日志 (P1): 一条记录 = 一次整理的完整证据 (提示词/原始输出/解析/门槛挡了什么/写库结果/库状态) */
	recordOrganize({
		...diagBase,
		topic,
		items: blockItems.map(it => ({c: it.content, t: it.type, i: it.importance})),
		gated: gatedItems.map(it => ({c: it.content, t: it.type, i: it.importance})),
		deadLink,
		write,
		summaryChars: summarySaved ? storedText.length : 0,
		blockId: diagBlockId,
		lib: diagLibSnapshot(store),
		note: resultNote,
	})
	// A3: 成功也登记一次 (带降级说明) —— 界面上"上次整理成功"与"最近一次怎么了"都靠它
	noteOrganize(completed, resultNote)
	persist()
	// A partial result and its checkpoint must survive reopening just like a complete batch.
	const saved = await flushMemoryPersist()
	if (!completed && callFailure) throw callFailure.error
	return completed && saved && generationOf(store) === generation
}

const summarySource = (store: MemoryStoreData, message: EvidenceMessage): EvidenceMessage | null => {
	if (message.origin === "touch" || !["user", "assistant"].includes(message.role)) return null
	const content = filterDeletedText(store, message.content)
	return content ? {...message, content: deletedTextUnchanged(store, message.content) ? message.content : content} : null
}

/** 重写单条旧摘要，保持原区间、长期记忆和整理游标。 */
export const repairHistorySummary = async (
	id: string, readMessages: () => readonly EvidenceMessage[], summarizeCall: (prompt: string, sourceAvailable: () => boolean) => Promise<string>,
): Promise<"saved" | "source" | "summary" | "storage"> => {
	const store = syncMemoryFromDisk()
	const generation = generationOf(store)
	const target = store.summaries.find(summary => summary.id === id)
	if (!target || unreadableFiles.has(FILE) || store.suppressedSummaryIds?.includes(id) ||
		summaryEvidenceBlocked(store, target.evidence, true, false)) return "source"
	const messages = readMessages()
	const range = summaryRepairRange(target, messages)
	if (!range) return "source"
	const batch = messages.slice(range.start, range.start + range.batch)
	const eligible = new Set(filterMemoryMessages(store, batch))
	const sources = batch.map(message => eligible.has(message) ? summarySource(store, message) : null)
	if (!sources.some(Boolean)) return "source"
	const currentTarget = () => {
		if (generationOf(syncMemoryFromDisk()) !== generation || cache !== store || unreadableFiles.has(FILE) ||
			store.suppressedSummaryIds?.includes(id) || summaryEvidenceBlocked(store, target.evidence, true, false)) return null
		const current = store.summaries.find(summary => summary.id === id)
		if (!current || current.content !== target.content || current.updatedAt !== target.updatedAt) return null
		const liveMessages = readMessages()
		const liveRange = summaryRepairRange(current, liveMessages)
		if (!liveRange) return null
		const liveBatch = liveMessages.slice(liveRange.start, liveRange.start + liveRange.batch)
		const eligibleNow = new Set(filterMemoryMessages(store, liveBatch))
		return sources.every((source, index) => {
			if (!source) return true
			const live = liveBatch[index]!
			return eligibleNow.has(live) && live.id === source.id && live.ts === source.ts && live.utcOffsetMinutes === source.utcOffsetMinutes && live.revision === source.revision &&
				live.role === source.role && live.origin === source.origin && summarySource(store, live)?.content === source.content
		}) ? current : null
	}
	let reply: string
	try {
		reply = await summarizeCall(buildSummaryRewritePrompt(sources), () => !!currentTarget())
	} catch (error) {
		if (!currentTarget()) return "source"
		throw error
	}
	const current = currentTarget()
	if (!current) return "source"
	const verified = validateSummary(reply, sources)
	if (typeof verified === "string") return verified === "source" ? "source" : "summary"
	if (summaryEvidenceBlocked(store, verified.evidence, false, false) || !deletedTextUnchanged(store, verified.text)) return "source"
	const at = Math.max(Date.now(), (current.updatedAt ?? current.createdAt) + 1)
	store.summaries = store.summaries.map(summary => summary === current ? {...summary,
		content: verified.text, evidence: verified.evidence, ...messageTimeRange(batch), updatedAt: at, tokenCount: Math.ceil(verified.text.length / 4),
	} : summary)
	const block = store.blocks?.find(block => block.id === id.replace(/^sum-/, "blk-"))
	if (block && needsSummaryRewrite(block.summary) && !store.suppressedSummaryIds?.includes(block.id) &&
		!summaryEvidenceBlocked(store, block.evidence, true, false)) {
		block.summary = verified.text
		block.evidence = verified.evidence
		block.updatedAt = Math.max(at, (block.updatedAt ?? block.createdAt) + 1)
	}
	persist()
	if (!await flushMemoryPersist()) return "storage"
	const saved = syncMemoryFromDisk()
	return generationOf(saved) === generation && saved.summaries.some(summary => summary.id === id && summary.content === verified.text)
		? "saved" : "source"
}
/**
 * 当前聊天数组里「下一个要摘要的消息」下标 (P5)。
 *
 * = 累计已摘要条数 - 累计已裁剪条数, 再夹到 `[0, total - RAW_WINDOW]`。
 * 裁剪会把已摘要的旧消息从数组里删掉, 所以"已摘要条数"必须减去"被删掉的条数"才是数组下标。
 * (旧实现是裁剪时把游标重置成保留条数, 等于把**没总结过的近端 20 条**标成已摘要 ⇒ 永久跳过。)
 *
 * 再跳过数组开头的**占位 system 条** (裁剪时插的"更早的对话已压缩"): 它不是真消息 ——
 * 让它占一个批次名额, 每批就会少总结一条真消息; 它还会成为区间指纹的一端, 使块的
 * fromTs 变成它的 ts (时间线显示成错乱的区间)。
 */
const historyTrimCount = (store: MemoryStoreData): number => Math.max(store.trimmedMsgCount ?? 0, readChatTrimmedCount())

const resumeIndex = (store: MemoryStoreData, messages: readonly {role?: string}[], trimmed = historyTrimCount(store)): number => {
	let i = Math.min(
		Math.max(0, (store.summarizedMsgCount ?? 0) - trimmed),
		Math.max(0, messages.length - RAW_WINDOW),
	)
	while (i < messages.length && messages[i]?.role === "system") i += 1
	return i
}

/**
 * 这次自动裁剪**最多**能安全删掉多少条 (P5)。
 *
 * 只允许删"已经进过摘要的那段前缀" —— 没被总结的消息一旦删掉就永远丢了 (实时通道默认关之后
 * 没有第二条路把它写进记忆)。返回 0 = 这次不该裁 (摘要失败/还没攒够可裁的内容)。
 */
export const historyTrimPlan = (total: number): {drop: number; trimmed: number} => {
	const store = syncMemoryFromDisk()
	const trimmed = historyTrimCount(store)
	const prefix = Math.max(0, (store.summarizedMsgCount ?? 0) - trimmed)
	return {drop: Math.min(prefix, Math.max(0, total - RAW_WINDOW)), trimmed}
}

export const safeTrimDrop = (total: number): number => historyTrimPlan(total).drop

/**
 * 「待整理 N 条」进度 (P4, 记忆库顶部提示用)。
 *
 * 用户看到的语义: **还有多少句话没进长期记忆**。口径 = 已滑出近端原文窗口、但还没被总结的
 * 消息数 (pending); 它攒到 `threshold` 时会自动整理一次。近端窗口内的消息不算"待整理" ——
 * 那些话 nori 直接看得见 (在上下文里), 不需要先变成记忆。
 */
export const organizeProgress = (messages: readonly Partial<EvidenceMessage>[]): {
	pending: number; threshold: number; deferred: number; retryKey?: string
} => {
	const store = load()
	const start = resumeIndex(store, messages)
	const end = Math.max(0, messages.length - RAW_WINDOW)
	const coverage = scanOrganizeBatches(messages, start, end, store.organizeBatches)
	return {pending: Math.max(0, end - coverage.next), threshold: SUMMARIZE_THRESHOLD,
		deferred: coverage.deferred.length, retryKey: coverage.deferred[0]?.key}
}

/**
 * 上下文里的**原文窗口** (P5, 空窗清零)。
 *
 * 旧行为是固定发"最后 20 条" (`slice(-20)`)。问题: 一条消息**掉出近端 20 条之后、被总结之前**
 * 既不在上下文里、也还没进记忆 —— 最长有 `SUMMARIZE_THRESHOLD-1 = 24` 条消息的空窗, 这期间
 * 指代类提问 ("那个游戏") 与情感连贯都会断, 而实时通道默认关之后没有别的东西兜它。
 *
 * 新行为: 发**最多 `RAW_WINDOW + MAX_SUMMARIZE_BATCH = 45` 条** —— 刚好覆盖"近端 20 条 +
 * 一整个待总结批次", 于是空窗归零 (滑出近端的都还在窗口里)。45 也是硬上限: 摘要连续失败时
 * 数组会一直涨, 有这个上限就不会让上下文无界膨胀。
 */
export const CONTEXT_RAW_MAX = RAW_WINDOW + MAX_SUMMARIZE_BATCH

/** 取本次要发进上下文的原文历史 (两个 WebView 入口共用同一规则) */
export const memoryHistoryForAi = <T extends MemoryUsageMessage>(messages: readonly T[], projectRanges = false): T[] =>
	filterMemoryMessages(syncMemoryFromDisk(), messages, projectRanges)

/** Check generation and deletion rules against the same published view for a recovered job. */
export const memoryWorkInputs = <T extends MemoryUsageMessage>(source: T, recent: readonly T[], generation: string) => {
	const store = syncMemoryFromDisk()
	if (unreadableFiles.has(FILE) || generationOf(store) !== generation) return
	return {eligible: filterMemoryMessages(store, [source]).length === 1, recent: filterMemoryMessages(store, recent, true)}
}

export const memoryProfileEntries = <Message extends EvidenceMessage & MemoryUsageMessage>(
	evidence: readonly Message[], view?: readonly MemoryItem[], includeArchive = true,
) => {
	const store = view ? load() : syncMemoryFromDisk()
	if (unreadableFiles.has(FILE)) return []
	const excluded = new Set((store.tombstones ?? []).map(item => item.id))
	const eligible = (view ?? store.memories).filter(item => !excluded.has(item.id) && !memoryBlocked(store, item))
	const sources = new Set(eligible.flatMap(item => (item.sourceMessages ?? []).map(source => source.id)))
	const current = evidence.filter(message => !!message.id && sources.has(message.id))
	const present = new Set(current.map(message => message.id))
	let proofs: ReadonlySet<string> | undefined
	return deriveProfile(eligible, filterMemoryMessages(store, current), includeArchive ? (source, content) => {
		if (present.has(source.id)) return
		const fragment = archivedExperience(source, content, proofs ??= readTrimmedExperienceProofs())
		return fragment && filterMemoryMessages(store, [fragment])[0]
	} : undefined)
}

export const chatProfileBlock = (query: string, evidence: readonly (EvidenceMessage & MemoryUsageMessage)[],
	coveredIds: readonly string[], coveredText: readonly string[], coveredSources: readonly string[] = []): string =>
	buildChatProfileBlock(memoryProfileEntries(evidence, undefined, false), query, new Set(coveredIds), coveredText, new Set(coveredSources))

export const memoryTextForAi = (text: string): string => filterDeletedText(syncMemoryFromDisk(), text)

/** 保留原消息供出队时核对来源版本。对模型可见的副本由 memoryChatOptions 构造。 */
export const contextHistory = <T extends MemoryUsageMessage & {error?: boolean}>(messages: T[]): T[] =>
	messages.filter(m => !m.error).slice(-CONTEXT_RAW_MAX)

/**
 * 「最近聊过」的块话题 (P5, 近况注入): 最近 1~2 个记忆块的主题, 一行。
 *
 * 为什么**只给主题、不给摘要**: 摘要已经由 summaryBlock() 按字符预算注入了 (最新的几条一定
 * 在里面), 再注入一遍是纯重复; 而"主题"是块结构独有的抓手 —— 指代类提问 (「那个游戏」)
 * 与情感连贯靠它接得上, 成本只有十几个字。
 */
export const recentTopicsBlock = (limit = 2, recent: readonly EvidenceMessage[] = []): string => {
	const store = syncMemoryFromDisk()
	return renderTopics(store, chatView(store, recent), limit)
}
const renderTopics = (store: MemoryStoreData, view: TemporaryView, limit = 2): string => {
	const topics = (store.blocks ?? [])
		.filter(b => b.topic.trim() && view.topic(b) && !genericSummaryTopic(b.topic) && !isGenericSummary(b.summary) &&
			summaryUsable(store, {id: b.id, content: `${b.topic}\n${b.summary}`, evidence: b.evidence}))
		.slice(-limit)
		.map(b => b.topic.trim())
	if (!topics.length) return ""
	// 新的在前 (块按时间正序存, slice 拿到的是最新的几个)
	return `【最近聊过】${topics.reverse().join(" · ")}`
}

/** One synchronous view per dispatch. Never reuse it across requests or after awaiting the model. */
export const prepareChatMemory = <T extends EvidenceMessage & MemoryUsageMessage>(selection: MemoryRecall,
	payload: readonly T[], journal: readonly T[], latest: T | undefined, timeAware: boolean, historical: boolean) => {
	const store = syncMemoryFromDisk()
	const checked = filterMemoryMessages(store, payload, true)
	if (latest && !checked.includes(latest)) throw new Error("当前消息涉及已删除的素材，请重新确认后再发送")
	const offered = new Set(checked.flatMap(m => m.id ? [m.id] : []))
	const additional = journal.filter(m => !m.id || !offered.has(m.id))
	const recent = [...filterMemoryMessages(store, additional, true), ...checked]
	const view = chatView(store, recent)
	return {history: view.history(checked, latest), recall: renderRecall(store, view, selection),
		summary: renderSummaries(store, view, timeAware, historical), topics: renderTopics(store, view)}
}

/**
 * 清空全部记忆与摘要
 */
export const clearMemory = (): void => {
	const old = syncMemoryFromDisk()
	const existingTombs = new Set((old.tombstones ?? []).map(t => t.id))
	const clearedIds = [...old.memories, ...old.summaries, ...(old.blocks ?? [])].map(item => item.id)
		.filter(id => !existingTombs.has(id))
	if (old) {
		markDeleted(old.memories)
		markDeleted(old.summaries)
		// 块也登记墓碑: 否则另一实例的旧 cache 落盘时会把已清空的块带回来 (块视图"清空后还在")
		markDeleted(old.blocks ?? [])
	}
	// 清空时跳过落盘合并: 否则磁盘旧内容会被并回来, 等于没清
	skipDiskMerge = false
	deletedIds.clear(); restoredIds.clear(); purgedIds.clear(); examplesCleared = false
	cache = {
		...EMPTY_MEMORY_STORE,
		resetAt: Math.max(Date.now(), (old.resetAt ?? 0) + 1),
		resetId: `reset-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		clearedIds,
		memories: [],
		summaries: [],
		summarizedMsgCount: 0,
		trimmedMsgCount: 0,
		// 墓碑保留: 被清掉的 id 不被另一实例的旧 cache 带回来
		tombstones: old?.tombstones ?? [],
		blocks: [],   // 新数组: 别与常量共享引用 (push 会污染 EMPTY_MEMORY_STORE)
		deletedBin: [],
		contentActions: old?.contentActions ?? [],
		suppressedSummaryIds: old?.suppressedSummaryIds ?? [],
	}
	persist()
}

/* ---------------- 记忆管理 (单条删除/固定) ---------------- */
const TAG_PIN = "pinned"

const isPinned = (m: MemoryItem): boolean => (m.tags ?? []).includes(TAG_PIN)

/**
 * 这条记忆是否"用户明确要求永久保留": 显式记住 / 核心。
 * 取消固定时必须保住它们的永久性 —— explicit 标签在 expireMemories 里并不被豁免
 * (那里只看 decayDays), 所以一旦 decayDays 被改回数字, 标签就救不回来了。
 */
const hasPermanentTag = (m: MemoryItem): boolean =>
	(m.tags ?? []).some(t => t === "explicit" || t === "core")

/**
 * 删除单条记忆（2026-09-28 改：**进回收站而不是直接消失**）。
 *
 * 之前只登记墓碑（id + 时间），内容当场就没了、**无法还原** —— 用户明确担心
 * 「误删掉之后模型一点都不记了」。现在条目带着 `deletedAt` 进 `deletedBin`：
 * 记忆库「已删除」区里可一键还原，确认不要了再「永久删除」。
 * 墓碑照旧登记（防止磁盘上的旧副本在落盘合并时把它带回生效列表）。
 */
export const deleteMemory = (id: string): boolean => {
	const store = syncMemoryFromDisk()
	if (!moveMemoryToBin(store, id)) return false
	persist()
	return true
}

const moveMemoryToBin = (store: MemoryStoreData, id: string): boolean => {
	const idx = store.memories.findIndex(m => m.id === id)
	if (idx < 0) return false
	const [item] = store.memories.splice(idx, 1)
	markDeleted([item])
	setContentAction(store, item, "deleted")
	const bin = store.deletedBin ?? (store.deletedBin = [])
	bin.unshift({...item, deletedAt: Date.now()})
	pruneBlockRefs(store)   // 顺带清掉块里的悬空引用 (不等下次载入)
	// 你把它删了 ⇒ 别再拿它当"该记"的例子 (示例集跟着你的取舍走, 见 stripFromExamples)
	stripFromExamples(store, item.content, false)
	return true
}

export const reviseMemory = (expected: MemoryItem, text: string, changed: boolean): boolean => {
	const store = syncMemoryFromDisk()
	const old = store.memories.find(item => item.id === expected.id)
	if (!old || !isActiveMemory(old) || decisionVersion(old) !== decisionVersion(expected)) return false
	const content = text.trim()
	if (changed && !content) return false
	const replacement = content ? makeMemoryItem({content, type: old.type, importance: old.importance,
		confidence: 1, tags: [...(old.tags ?? [])]}) : null
	if (replacement && (replacement.content !== content || normalizeContent(content) === normalizeContent(old.content))) return false
	if (changed) {
		const at = Math.max(Date.now(), old.updatedAt + 1)
		store.memories = store.memories.map(item => item.id === old.id ? {...old, invalidAt: at,
			updatedAt: at, supersededBy: replacement?.id} : item)
		stripFromExamples(store, old.content, false)
	} else if (!moveMemoryToBin(store, old.id)) return false
	if (replacement) {
		replacement.sourceKind = "manual"
		replacement.sourceTs = Math.max(Date.now(), old.updatedAt + 2)
		replacement.updatedAt = replacement.sourceTs
		replacement.decayDays = old.decayDays
		replacement.retentionBeforePin = old.retentionBeforePin
		setContentAction(store, replacement, "authorized")
		store.memories.push(replacement)
	}
	persist()
	return true
}

/**
 * 固定/取消固定一条记忆: 固定 = 打 pinned 标签 + 永不衰减 (decayDays=null);
 * 取消固定恢复保存的原保留策略；旧固定条目缺原值时保持当前策略，不猜测过去。
 * 刷新 updatedAt 保证双实例落盘合并取最新。
 */
export const pinMemory = (id: string, pin: boolean): boolean => {
	const store = syncMemoryFromDisk()
	const m = store.memories.find(x => x.id === id)
	if (!m) return false
	if (isPinned(m) === pin) return true
	store.memories = store.memories.map(x => {
		if (x.id !== id) return x
		const tags = new Set(x.tags ?? [])
		if (pin) tags.add(TAG_PIN)
		else tags.delete(TAG_PIN)
		const retentionBeforePin = pin ? x.decayDays : x.retentionBeforePin
		const decayDays = pin || hasPermanentTag(x) ? null : (retentionBeforePin !== undefined ? retentionBeforePin : x.decayDays)
		return {
			...x,
			tags: [...tags],
			decayDays,
			retentionBeforePin: pin ? retentionBeforePin : undefined,
			updatedAt: Math.max(Date.now(), x.updatedAt + 1),
		}
	})
	persist()
	return true
}

/** 是否已固定 (供 UI 显示) */
export const isMemoryPinned = (id: string): boolean => {
	const store = load()
	const m = store.memories.find(x => x.id === id)
	return !!m && isPinned(m)
}

/* ---------------- 清空/清理前自动备份 + 撤销 (A2) ---------------- */
const BACKUP_FILE = "memory.before-clear.json"

/** 清空/清理前调用: 把当前库快照存到固定备份文件 (覆盖最近一次), 供"撤销"恢复 */
export const backupMemoryNow = (): boolean => {
	try {
		const store = syncMemoryFromDisk()
		if (!store.memories.length && !store.summaries.length) return false
		return writeFile(BACKUP_FILE, JSON.stringify(store))
	} catch {
		return false
	}
}

/** 是否有一份可恢复的备份 (供 UI 决定按钮态) */
export const hasMemoryBackup = (): boolean => {
	try {
		return !!tryParse(readFile(BACKUP_FILE))
	} catch {
		return false
	}
}

/** 撤销上一次清空/清理: 用固定备份整体替换当前库 */
export const restoreMemoryBackup = (): boolean => {
	try {
		const backup = tryParse(readFile(BACKUP_FILE))
		if (!backup) return false
		// 恢复旧备份不等于重新授权已单独删除的资料；保留当前身份和范围约束。
		const previous = syncMemoryFromDisk()
		const clearedIds = new Set(previous.clearedIds ?? [])
		const guarded = mergeStores({...backup, resetAt: previous.resetAt, resetId: previous.resetId},
			{...EMPTY_MEMORY_STORE, resetAt: previous.resetAt, resetId: previous.resetId,
				memories: [], summaries: [], tombstones: previous.tombstones?.filter(t => !clearedIds.has(t.id) || t.at > (previous.resetAt ?? 0)),
				contentActions: previous.contentActions, suppressedSummaryIds: previous.suppressedSummaryIds})
		skipDiskMerge = false
		deletedIds.clear()
		restoredIds.clear(); purgedIds.clear(); examplesCleared = false
		guarded.resetAt = Math.max(Date.now(), (previous.resetAt ?? 0) + 1, (backup.resetAt ?? 0) + 1)
		guarded.resetId = `restore-${Date.now()}-${Math.random().toString(36).slice(2)}`
		guarded.clearedIds = []
		// 排除守卫不应把 v1 备份提前标成 v2；仍须走原有块迁移。
		guarded.schemaVersion = backup.schemaVersion
		cache = guarded
		// 备份可能是重构前存的 (没有 blocks 字段): 就地补结构, 让内存里的库与载入路径一致。
		// 传空 rawMain ⇒ 不写 v1 快照 (那份快照只对应 memory.json 的迁移, 不该被备份文件顶替)。
		migrateToBlocks(cache, "")
		pruneBlockRefs(cache)
		persist()
		return true
	} catch {
		return false
	}
}

/* ---------------- C3 目标陪伴 (陪着你的事, 隔几天自然问进展) ---------------- */
const TAG_GOAL = "goal"
/** 两次关心的最小间隔: 3 天 (设目标当天不打扰) */
const GOAL_CARE_INTERVAL_MS = 3 * 24 * 3600 * 1000
/** "目标收尾判定"的 LLM 超时 (ms): 超时就当没判出来 —— 宁可不删, 也不阻塞回复 */
const GOAL_DONE_TIMEOUT_MS = 4000

/** 全部目标 (新→旧)。作废的（已收尾/被纠正的）不再算目标。 */
export const listGoals = (): MemoryItem[] => {
	const store = load()
	return store.memories
		.filter(m => (m.tags ?? []).includes(TAG_GOAL) && isActiveMemory(m))
		.sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt))
}

/** 记下一个目标 (type=project + goal 标签, 长期不衰减; 与已有项目记忆重叠时并入升级) */
export const addGoal = (text: string): boolean => {
	const content = text.trim().slice(0, 120)
	if (!content) return false
	const store = syncMemoryFromDisk()
	const item: MemoryItem = {
		id: `g_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`,
		content,
		type: "project",
		importance: 0.85,
		confidence: 0.9,
		createdAt: Date.now(),
		updatedAt: Date.now(),
		lastAccessedAt: 0,
		accessCount: 0,
		tags: [TAG_GOAL],
		decayDays: null,
		sourceKind: "manual",
	}
	if (unreadableFiles.has(FILE) || !writableItems(store, [item]).length) return false
	const result = applyMerge(store, [item])
	if (result.changed) persist()
	return true
}

/** 删除一个目标 (同单条删除) */
export const removeGoal = (id: string): boolean => deleteMemory(id)

/** 选择只读。只有实际呈现关心台词后才更新冷却。 */
export interface GoalCareSelection {id: string; version: string; generation: string; question?: string; prompt?: string; line: string}
export const selectGoalCare = (query = "", state: QuietState = {}): GoalCareSelection | null => {
	if (state.quietUntil || !allowGoalReminder(query)) return null
	const store = syncMemoryFromDisk()
	const goals = unreadableFiles.has(FILE) ? [] : listGoals().filter(goal =>
		!goalPaused(state, goal.content) && !memoryBlocked(store, goal) && allowGoalReminder(goal.content, true))
	const dueAt = (g: MemoryItem): number => Math.max(g.lastGoalCareAt ?? g.updatedAt ?? 0, g.createdAt ?? 0)
	const oldest = goals.sort((a, b) => dueAt(a) - dueAt(b))[0]
	const now = Date.now()
	if (!oldest || now - dueAt(oldest) < GOAL_CARE_INTERVAL_MS) return null
	const days = Math.max(1, Math.round((now - dueAt(oldest)) / 86400000))
	const question = /^[^\p{C}「」【】。！？!?]{1,64}$/u.test(oldest.content) ? `关于「${oldest.content}」，最近进展怎么样？` : undefined
	return {id: oldest.id, version: decisionVersion(oldest), generation: generationOf(store), question,
		line: `对了，你说要「${oldest.content}」的，进展怎么样啦？不要有压力哦，我就是问问。`,
		prompt: question ? `【自然地关心】主人已有 ${days} 天没被问到这个目标。如果和这次对话合适，可以追加一句独立的问题：${question} 请原样使用这句，省略也可以。不要引用这条说明。` : undefined}
}
export const commitGoalCare = (selection: GoalCareSelection): boolean => {
	const store = syncMemoryFromDisk()
	if (generationOf(store) !== selection.generation || unreadableFiles.has(FILE)) return false
	const current = store.memories.find(m => m.id === selection.id)
	if (!current || !isActiveMemory(current) || memoryBlocked(store, current) || decisionVersion(current) !== selection.version) return false
	const now = Date.now()
	store.memories = store.memories.map(m => m.id === current.id
		? {...m, lastGoalCareAt: now, lastGoalCareFrom: m.lastGoalCareAt ?? 0, updatedAt: Math.max(now, m.updatedAt + 1)} : m)
	persist()
	void flushMemoryPersist()
	return true
}

/** Closing a goal keeps its original record and outcome in inactive history. */
export const closeGoal = (id: string, outcome: GoalOutcome, version?: string): boolean => {
	const store = syncMemoryFromDisk()
	const goal = store.memories.find(m => m.id === id && m.tags.includes(TAG_GOAL) && isActiveMemory(m))
	if (!goal || unreadableFiles.has(FILE) || memoryBlocked(store, goal) || (version && decisionVersion(goal) !== version)) return false
	const at = Math.max(Date.now(), goal.updatedAt + 1)
	store.memories = store.memories.map(m => m.id === id ? {...m, invalidAt: at, updatedAt: at, goalOutcome: outcome} : m)
	persist()
	return true
}

/** Resolve only current goals and retain their outcome in history after persistence. */
export const pruneDoneGoals = async (
	userText: string,
	llmCall: MemoryModelCall | null,
	recent: {role: string; content: string}[] = [],
	source?: EvidenceMessage,
	sourceAvailable?: () => boolean,
): Promise<string[]> => {
	if (!llmCall || sourceAvailable?.() === false || (source && !matchesLiveSource(source, userText))) return []
	const statements = goalStatements(userText)
	if (!statements.length) return []
	const store = syncMemoryFromDisk()
	const generation = generationOf(store)
	const goals = listGoals().filter(goal => !memoryBlocked(store, goal))
		.map(goal => ({id: goal.id, content: goal.content, version: decisionVersion(goal)}))
	if (!goals.length) return []
	const offered = new Map(goals.map(goal => [goal.id, goal.version]))
	let raw: string
	try {
		raw = await withTimeout(llmCall(buildLlmGoalDonePrompt(goals, userText, recent),
			() => candidatesCurrent(offered)), GOAL_DONE_TIMEOUT_MS)
	} catch (error) {
		if (sourceAvailable) throw error
		return []
	}
	if (generationOf(syncMemoryFromDisk()) !== generation || sourceAvailable?.() === false || (source && !matchesLiveSource(source, userText))) return []
	const outcomes = resolvedGoalOutcomes(raw, goals, statements)
	const closed = goals.filter(({id, version}) => {
		const outcome = outcomes.get(id)
		return outcome && closeGoal(id, outcome, version)
	})
	if (!closed.length) return []
	if (!await flushMemoryPersist()) {
		if (sourceAvailable) throw new Error("目标结果尚未落盘")
		return []
	}
	const saved = syncMemoryFromDisk()
	if (generationOf(saved) !== generation) return []
	return closed.filter(({id}) => saved.memories.some(m => m.id === id && m.invalidAt && m.goalOutcome === outcomes.get(id)))
		.map(goal => goal.content)
}

/**
 * 裁剪历史后**登记被裁掉的条数**。每次自动裁剪后必须调用一次 (P5 改语义, 见下)。
 *
 * 旧语义是"把游标重置成保留条数", 注释里写"保留的每条都已经摘要过" —— **这句是错的**:
 * 裁剪保留的正是**最近的 20 条原文**, 它们是数组里最没被总结过的一批。重置之后
 * `summarizedMsgCount` 把它们标成已摘要, 下一次总结就从第 21 条往后取, 那 20 条被永久跳过,
 * 最终被下一次裁剪无声删掉。实测复现: `tmp-memcheck/probe-trim-skip.mjs`
 * (覆盖区间 0~24 → 45~69, 中间的 25~44 一条都没进摘要)。
 *
 * 新语义: 两个计数都**只增不减**, 游标在数组里的实际下标由两者相减得出
 * (见 summaryStartIndex / trimmedMsgCount 注释)。这样双实例落盘合并取 max 依旧安全,
 * 裁剪也不会再让任何消息被跳过。
 *
 * @param droppedCount 本次裁剪**删掉**的消息条数 (含被删掉的占位 system 消息)
 */
export const notifyHistoryTrimmed = (droppedCount: number): void => {
	const store = load()
	const n = Math.max(0, Math.floor(droppedCount) || 0)
	if (!n) return
	store.trimmedMsgCount = (store.trimmedMsgCount ?? 0) + n
	persist()
}

/**
 * 仅供测试: 暴露"改口"判据本体 (偏好族 ∪ 意愿族)。
 * 为什么要暴露: 这条判据会**自动作废**用户数据, 必须能用一张大表把**正例与反例**都钉住
 * (反例比正例更重要 —— 误作废 = 用户看到记忆莫名进了历史)。见 run-tests 的 T30。
 */
export const __isReversalForTest = (oldContent: string, newContent: string): boolean =>
	isReversal(oldContent, newContent)

/** 直接读写摘要游标 (仅供测试: 用于模拟双实例游标错位) */export const __getSummaryCursorForTest = (): number => load().summarizedMsgCount
export const __setSummaryCursorForTest = (n: number): void => {
	load().summarizedMsgCount = Math.max(0, Math.floor(n) || 0)
}

/**
 * 仅供测试: 清掉"本次运行最后一次整理"的登记 (模拟 App 刚启动)。
 * 为什么要暴露: `lastOrganize` 是模块级内存态, 一旦某个用例整理过它就有值 ——
 * 没有这个钩子就**永远测不到**"刚启动时它是空的"这个初始态 (A3 的诚实性靠它)。
 */
export const __resetOrganizeStateForTest = (): void => { lastOrganize = null }

/** 测试里的独立文件系统不代表真实的跨窗口重载，显式隔离会话状态。 */
export const __resetMemorySessionForTest = (): void => {
	if (persistTimer) clearTimeout(persistTimer)
	if (retryTimer) clearTimeout(retryTimer)
	persistTimer = null; retryTimer = null; cache = null; lastWrittenRaw = null
	deletedIds.clear(); restoredIds.clear(); purgedIds.clear()
	unreadableFiles.clear()
	examplesCleared = false; skipDiskMerge = false; backupDirty = false; lastPersistError = ""; retryCount = 0
}

/**
 * 重新从磁盘加载记忆库: 悬浮窗等另一实例可能已写入新记忆, 而本实例的 cache
 * 是启动时加载的旧快照. 打开记忆页面/设置前调用, 让另一窗口记的内容可见.
 */
export const reloadMemory = (): void => {
	const pending = persistTimer || lastPersistError ? cache : null
	const raw = readFile(FILE)
	cache = null
	load()
	if (pending) adoptFromDisk(pending)
}

export type {MemoryItem, MemorySummary, MemoryBlock} from "./core"
export type {MemoryType} from "./core"

export {tryParse as parseMemorySnapshot}

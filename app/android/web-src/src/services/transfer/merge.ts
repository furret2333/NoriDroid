import {parseJournal, type ChatMsg} from "../chat/history"
import type {ChatBookmark} from "../chat/bookmarks"
import {L2D_FPS_OPTIONS} from "../live2d/frameCap"
import {parseStore} from "../nori-diary"
import {parsePomoBackup} from "../pomodoro"
import {choiceChannels} from "../radio/catalog"
import {evergreenTopics, mergeTopics, topicKey, type Topic} from "../radio/feed"
import {tastes} from "../radio/preferences"
import {readTrack} from "../radio/reading"
import {memorySnapshot, mergeMemory} from "./memory"

export {memoryUndo} from "./memory"

function requireRow(ok: unknown): asserts ok {
	if (!ok) throw Error("数据版本或字段不兼容")
}
const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every(v => typeof v === "string" && v.length <= 4200)
const nonempty = (s: unknown) => typeof s === "string" && !!s.trim()
const positive = (n: number) => Number.isFinite(n) && n >= 0
const unique = <T>(a: T[], b: T[], key: (item: T) => string) => {
	const known = new Set(a.map(key))
	return [...a, ...b.filter(item => {
		const id = key(item)
		if (known.has(id)) return false
		known.add(id)
		return true
	})]
}
const range = (min: number, max: number) => (v: unknown) => typeof v === "number" && v >= min && v <= max
const oneOf = (...values: unknown[]) => (value: unknown) => values.includes(value)
const displayRules = {
	bubbleScale: range(0.7, 1.8), bubbleWidth: range(55, 95), renderScale: range(0.5, 3), l2dFps: oneOf(...L2D_FPS_OPTIONS),
	uiFont: oneOf("system","wenkai","kuaile"), backgroundMode: oneOf("off","datasea","deep-sea"), deepseaQuality: oneOf("fine","balanced"),
	ttsVolume: range(0, 1), bgmVolume: range(0, 1), sfxVolume: range(0, 1), floatBubbleW: range(55, 95),
	floatRenderScale: range(0.5, 3), lookSens: range(0.1, 0.5), lookFlipX: oneOf(true, false), lookFlipY: oneOf(true, false),
}
export function display(raw: string) {
	const settings = JSON.parse(raw || "{}")
	requireRow(typeof settings === "object" && !!settings && !Array.isArray(settings))
	const values: Record<string, unknown> = {}
	for (const [key, valid] of Object.entries(displayRules)) {
		if (settings[key] === undefined) continue
		requireRow(valid(settings[key]))
		values[key] = settings[key]
	}
	return JSON.stringify(values)
}
export const portable = (key: string) => ["radio.interests.v1", "radio.preferences.v1", "radio.reading.v1.books"].includes(key) ||
	/^radio\.reading\.v1\.thread\.[1-9]\d{0,14}$/.test(key) || /^nori\.character\.v1\.[\w.-]{1,90}$/.test(key)

function journal(raw: string) {
	const data = JSON.parse(raw)
	const parsed = parseJournal(raw)
	const entries = Array.isArray(data) ? data : data.msgs
	requireRow(entries.length === parsed.msgs.length && new Set(parsed.msgs.map(m => m.id)).size === parsed.msgs.length)
	requireRow(entries.every((m: ChatMsg) => m.id === undefined || nonempty(m.id)))
	requireRow(data.cutoff === undefined || positive(data.cutoff))
	requireRow(data.trimmedCount === undefined || (Number.isSafeInteger(data.trimmedCount) && data.trimmedCount >= 0))
	requireRow(data.trimmedIds === undefined || strings(data.trimmedIds) && data.trimmedIds.every(nonempty))
	requireRow(data.trimmedExperiences === undefined || Array.isArray(data.trimmedExperiences) &&
		data.trimmedExperiences.length === parsed.trimmedExperiences?.length)
	for (const m of parsed.msgs) {
		if (m.ts === undefined && m.id?.startsWith("legacy:unknown:")) m.ts = 0
		requireRow(nonempty(m.id) && positive(m.ts) && (m.origin === undefined || m.origin === "input" || m.origin === "touch"))
		requireRow(m.revision === undefined || (Number.isSafeInteger(m.revision) && m.revision >= 0))
		requireRow(m.replyStatus === undefined || ["interrupted","stopped"].includes(m.replyStatus))
		requireRow(m.placeholder === undefined || typeof m.placeholder === "boolean")
		requireRow(m.alternatives === undefined || Array.isArray(m.alternatives) &&
			m.alternatives.length <= 5 && m.alternatives.every(nonempty))
		for (const n of [m.utcOffsetMinutes,m.quietUntil,m.remindersUntil]) requireRow(n === undefined || Number.isFinite(n))
		requireRow(m.quietGoals === undefined || Array.isArray(m.quietGoals) &&
			m.quietGoals.every(g => g && nonempty(g.key) && positive(g.until)))
	}
	return parsed
}
const message = ({id, role, content, ts, origin, utcOffsetMinutes, revision, replyStatus, alternatives,
	placeholder, quietUntil, remindersUntil, quietGoals}: ChatMsg): ChatMsg => ({
	id, role, content, ts, origin, utcOffsetMinutes, revision, replyStatus, alternatives, placeholder, quietUntil,
	remindersUntil, quietGoals: quietGoals?.map(({key, until}) => ({key, until})),
})
function chat(before: string, incoming: string) {
	const live = before ? journal(before) : parseJournal("")
	const backup = journal(incoming)
	const present = new Set(live.msgs.map(m => m.id))
	const excluded = new Set(live.trimmedIds)
	const trimmedIds = [...new Set([...(live.trimmedIds ?? []), ...(backup.trimmedIds ?? []).filter(id => !present.has(id))])]
	const guarded = new Set(trimmedIds)
	const trimmedExperiences = unique(live.trimmedExperiences ?? [], (backup.trimmedExperiences ?? [])
		.filter(e => guarded.has(e.id) && !excluded.has(e.id)), e => JSON.stringify([e.id,e.proof]))
	const fresh = backup.msgs.filter(m => !guarded.has(m.id!) &&
		(m.role === "system" ? !before : (!live.cutoff || m.ts > live.cutoff) &&
			(!m.id!.startsWith("legacy:") || m.ts >= backup.cutoff))).map(message)
	const msgs = unique(live.msgs, fresh, row => row.id!)
	// 保留旧格式基于时间的删除范围，但不能借此裁掉本机仍在使用的旧消息。
	const safeCutoff = live.msgs.reduce((limit, m) => m.id?.startsWith("legacy:") && m.ts > 0 ?
		Math.min(limit, m.ts) : limit, backup.cutoff)
	const cutoff = Math.max(live.cutoff, safeCutoff)
	if (before && cutoff === live.cutoff && msgs.length === live.msgs.length && trimmedIds.length === excluded.size &&
		trimmedExperiences.length === (live.trimmedExperiences?.length ?? 0)) return before
	msgs.sort((a,b) => a.role === "system" ? -1 : b.role === "system" ? 1 : a.ts - b.ts)
	// 正在本机整理的消息保留原租约，来自备份的消息只有正文、版本和静默范围。
	return JSON.stringify({v: 1, cutoff, msgs, trimmedIds,
		trimmedCount: before ? live.trimmedCount : backup.trimmedCount, trimmedExperiences})
}

function diary(raw: string) {
	const data = parseStore(raw)
	const entries = data.entries.filter(e => !(e.date in data.suppressed)).map(({date, content, mood, msgCount,
		createdAt, updatedAt, revision, status, sourceUserCount, sourceAssistantCount, sampleCount,
		sourceFingerprint, favorite, editedByUser, note}) => ({date, content, mood, msgCount, createdAt, updatedAt,
		revision, status, sourceUserCount, sourceAssistantCount, sampleCount, sourceFingerprint, favorite, editedByUser, note}))
	return {...data, entries}
}
function mergeDiary(before: string, incoming: string) {
	const archive = diary(incoming)
	if (!before) return JSON.stringify(archive)
	const local = diary(before)
	const entries = unique(local.entries, archive.entries.filter(e => !(e.date in local.suppressed)), e => e.date)
	const seen = new Set(local.entries.map(e => e.date))
	const suppressed = {...local.suppressed}
	for (const [date, stamp] of Object.entries(archive.suppressed)) {
		if (!seen.has(date) && !(date in suppressed)) suppressed[date] = stamp
	}
	if (entries.length === local.entries.length && Object.keys(suppressed).length === Object.keys(local.suppressed).length) return before
	return JSON.stringify({...local, entries, suppressed, revision: local.revision + 1})
}

function bookmarks(raw: string) {
	const data = JSON.parse(raw)
	requireRow((data?.version === 1 || data?.version === undefined && data?.v === 1) && Array.isArray(data.items))
	return data.items.map(({messageId, segment, text, ts, version}: ChatBookmark & {version?: string}) => {
		requireRow(nonempty(messageId) && nonempty(text) && Number.isSafeInteger(segment) && segment >= 0 &&
			positive(ts) && (version === undefined || nonempty(version)))
		return {messageId, segment, text, ts, version}
	}) as (ChatBookmark & {version?: string})[]
}

function continuation(raw: string) {
	const {v, note, meta} = JSON.parse(raw)
	requireRow(v === 1 && (note === null || typeof note === "string" && note.length <= 500))
	if (meta === undefined) return {v, note}
	const {revision, status, created, eligible, initiator, source} = meta
	requireRow(Number.isSafeInteger(revision) && revision > 0 && ["shelved","ended","active"].includes(status) &&
		positive(eligible) && positive(created) && initiator === "user")
	if (source !== undefined) requireRow(["message","radio","artwork"].includes(source?.kind) && nonempty(source.id) && nonempty(source.version))
	return {v, note, meta: {revision, status, created, eligible, initiator,
		source: source && {kind: source.kind, id: source.id, version: source.version}}}
}

// 与原生 PomodoroLedger.apply 使用相同的最佳成绩下界。事件水位只属于当前设备。
export function focusSnapshot(raw: string): string {
	const {stats} = parsePomoBackup(raw)
	const {v, total, best} = stats
	requireRow(v === 2 && total && best && positive(total.focusMin) && positive(total.countUpMin) &&
		Number.isSafeInteger(total.done) && positive(best.dayMin) && Number.isSafeInteger(best.streak))
	let {dayMin, streak} = best
	let previous = -Infinity, run = 0
	const days = Object.fromEntries(Object.keys(stats.days).sort().map(date => {
		const {focusMin, countUpMin, done, abort, focusMs, countUpMs, completedCount,
			completedFocusMin, switched, stopped} = stats.days[date]
		requireRow([focusMin,countUpMin,done,abort,focusMs,countUpMs,completedCount,completedFocusMin,switched,stopped]
			.some(n => n !== undefined))
		const minutes = (focusMin ?? 0) + (countUpMin ?? 0)
		requireRow(minutes <= 1e15)
		dayMin = Math.max(dayMin, minutes)
		if (minutes > 0 || done > 0) {
			const time = Date.parse(date + "T00:00:00Z")
			run = time - previous === 86400000 ? run + 1 : 1
			streak = Math.max(streak, run)
			previous = time
		}
		return [date, {focusMin, countUpMin, done, abort, focusMs, countUpMs, completedCount, completedFocusMin, switched, stopped}]
	}))
	const celebrated = stats.celebrated && Object.fromEntries(Object.entries(stats.celebrated).sort(([a],[b]) => a.localeCompare(b)))
	return JSON.stringify({kind: "nori-pomodoro", version: 1, stats: {v, days, total: {
		focusMin: total.focusMin, countUpMin: total.countUpMin, done: total.done}, best: {dayMin, streak}, celebrated}})
}
function mergeFocus(before: string, incoming: string) {
	const next = focusSnapshot(incoming)
	if (!before) return next
	const current = focusSnapshot(before)
	const {days, total, best, celebrated} = JSON.parse(current).stats
	if (Object.keys(days).length || Object.keys(celebrated ?? {}).length ||
		total.focusMin || total.countUpMin || total.done || best.dayMin || best.streak || current === next) return before
	return next
}

export function portableTopic(item: Topic): Topic {
	const topic = item?.url === "" ? evergreenTopics.find(t => t.title === item.title) : mergeTopics([item])[0]
	requireRow(topic)
	return topic
}
function single(name: string, raw: string) {
	if (name === "continuation.json") return continuation(raw)
	if (name.startsWith("radio.reading.v1.thread.")) return readTrack(raw, name)
	const item = JSON.parse(raw)
	if (name.startsWith("nori.character.")) {
		const {page, updated, shown, sketch, interest, plan} = item
		requireRow(Number.isInteger(page) && page >= 1 && page <= 9999 && positive(updated) && positive(shown) &&
			[sketch,interest,plan].every(v => typeof v === "string" && v.length <= 100))
		return {page, updated, shown, sketch, interest, plan}
	}
	requireRow(name === "radio.preferences.v1")
	const {extra, muted, less, seen, follow, hideRead, taste} = item
	requireRow([extra,muted,less,seen,follow].every(v => strings(v) && v.length <= 600) &&
		typeof hideRead === "boolean" && Number.isInteger(taste) && tastes[taste])
	return {extra: choiceChannels.filter(channel => extra.includes(channel)), muted, less, seen: [], follow, hideRead, taste}
}
export function mergeData(name: string, before: string, incoming: string): string {
	if (name === "chat.json") return chat(before, incoming)
	if (name === "memory.json") return mergeMemory(before, incoming)
	if (name === "nori-diary.json") return mergeDiary(before, incoming)
	if (name === "focus") return mergeFocus(before, incoming)
	if (name === "settings.json") {
		const patch = JSON.parse(display(incoming))
		requireRow(Object.keys(patch).length === Object.keys(JSON.parse(incoming)).length)
		const current = JSON.parse(display(before))
		return display(JSON.stringify({...patch, ...current}))
	}
	if (name === "chat-bookmarks.json") {
		const local = before ? bookmarks(before) : []
		const items = unique(local, bookmarks(incoming), v => JSON.stringify([v.messageId, v.segment]))
		return before && items.length === local.length ? before : JSON.stringify({version: 1, items})
	}
	requireRow(name === "continuation.json" || portable(name))
	if (name === "radio.interests.v1") {
		const local = before ? JSON.parse(before) : [], item = JSON.parse(incoming)
		requireRow(strings(local) && strings(item))
		const result = unique(local, item, s => s)
		return before && result.length === local.length ? before : JSON.stringify(result)
	}
	if (name === "radio.reading.v1.books") {
		const books = (raw: string): Topic[] => {
			const data = JSON.parse(raw)
			requireRow(Array.isArray(data) && data.length <= 200)
			return data.map(portableTopic)
		}
		const local = before ? books(before) : []
		const result = unique(local, books(incoming), topicKey)
		if (result.length > 200) throw Error("合并会超过 200 条收藏")
		return before && result.length === local.length ? before : JSON.stringify(result)
	}
	const data = single(name, incoming)
	if (before) single(name, before)
	return before || JSON.stringify(data)
}

export const snapshotData = (name: string, raw: string) =>
	name === "memory.json" ? memorySnapshot(raw) : mergeData(name, "", raw)

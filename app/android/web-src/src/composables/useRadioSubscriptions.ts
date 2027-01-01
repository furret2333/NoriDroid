import {computed, reactive, ref} from "vue"
import {FeedError, mergeTopics, topicKey, type Topic} from "../services/radio/feed"
import {additions, readSubscription, schedule, subKey, type Subscription} from "../services/radio/subscriptions"

const key = "radio.subscriptions.v1"
const cache = "radio.subscriptionCache.v1"
interface State {
	items: Topic[]
	checked: number
	retry: number
	error: string
	unread: string[]
}
const empty = (): State => ({items: [], checked: 0, retry: 0, error: "", unread: []})

export function useRadioSubscriptions() {
	const list = ref<Subscription[]>([])
	const slots = reactive(new Map<string, State>())
	const busy = reactive(new Set<string>())
	const jobs = new Map<string, AbortController>()
	const error = ref("")
	let loaded = false
	let active = false
	const rows = computed(() => list.value.map(entry => {
		const id = subKey(entry)
		return {id, entry, state: slots.get(id)!, loading: busy.has(id)}
	}))
	const items = computed(() => rows.value.flatMap(row => row.state.items))
	const unread = computed(() => new Set(rows.value.flatMap(row => row.state.unread)))
	function persist() {
		try {
			localStorage.setItem(cache, JSON.stringify(Object.fromEntries(slots)))
			error.value = ""
		} catch { error.value = "订阅缓存未保存，请检查本机空间" }
	}
	function save(next: Subscription[]) {
		try {
			localStorage.setItem(key, JSON.stringify(next))
			list.value = next
			return true
		} catch { error.value = "订阅清单未保存，请检查本机空间"; return false }
	}
	function enter() {
		active = true
		if (!loaded) {
			loaded = true
			try {
				const saved = JSON.parse(localStorage.getItem(key) || "[]")
				list.value = additions([], saved)
				for (const entry of list.value) slots.set(subKey(entry), empty())
				const data = JSON.parse(localStorage.getItem(cache) || "{}")
				for (const {id, entry, state} of rows.value) {
					const raw = data?.[id]
					if (!Array.isArray(raw?.items)) continue
					state.items = mergeTopics(raw.items, 12).filter(t => t.subscription === (entry.show ? "podcast" : "rss"))
					if (state.items.length && Number.isFinite(raw.checked) && raw.checked <= Date.now()) state.checked = raw.checked
					if (Number.isFinite(raw.retry) && raw.retry < Date.now() + 86401000) state.retry = raw.retry
					if (typeof raw.error === "string") state.error = raw.error.slice(0, 100)
					if (Array.isArray(raw.unread)) state.unread = state.items.map(topicKey).filter(k => raw.unread.includes(k))
				}
			} catch { error.value = "本机订阅记录读取不完整" }
		}
		refresh()
	}
	function add(entries: Subscription[], preview?: Topic[]) {
		const next = additions(list.value, entries)
		if (!next.length || !save([...list.value, ...next])) return false
		for (const entry of next) {
			const state = empty()
			if (next.length === 1 && preview) {
				state.items = preview
				state.checked = Date.now()
			}
			slots.set(subKey(entry), state)
		}
		persist()
		refresh()
		return true
	}
	function stop(id: string) {
		jobs.get(id)?.abort()
		jobs.delete(id)
		busy.delete(id)
	}
	function configure(id: string, change: Pick<Subscription, "group" | "minutes" | "paused">) {
		const next = list.value.map(row => subKey(row) === id ? {...row, ...schedule({...row, ...change})} : row)
		if (!save(next)) return
		if (change.paused) stop(id)
		refresh()
	}
	function move(id: string, step: -1 | 1, group?: string) {
		const next = list.value.slice()
		const index = next.findIndex(entry => subKey(entry) === id)
		if (index < 0) return
		let target = index + step
		while (next[target] && group !== undefined && next[target].group !== group) target += step
		if (!next[target]) return
		;[next[index], next[target]] = [next[target], next[index]]
		save(next)
	}
	function remove(id: string) {
		if (!save(list.value.filter(entry => subKey(entry) !== id))) return
		stop(id)
		slots.delete(id)
		persist()
		pump()
	}
	function mark(key?: string) {
		let changed = false
		for (const state of slots.values()) {
			if (!state.unread.length || key && !state.unread.includes(key)) continue
			state.unread = key ? state.unread.filter(k => key !== k) : []
			changed = true
		}
		if (changed) persist()
	}
	async function read(entry: Subscription) {
		const id = subKey(entry)
		const state = slots.get(id)!
		const job = new AbortController()
		jobs.set(id, job)
		try {
			const result = await readSubscription(entry, job.signal)
			if (job.signal.aborted) return
			const known = new Set(state.items.map(topicKey))
			const merged = mergeTopics([...state.items, ...result.items], 12)
			state.unread = merged.map(topicKey).filter(k => state.unread.includes(k) || state.checked > 0 && !known.has(k))
			state.items = merged
			state.checked = Date.now()
			state.retry = 0
			state.error = ""
			if (entry.name !== result.entry.name || entry.url !== result.entry.url) {
				save(list.value.map(row => subKey(row) === id ? {...row, name: result.entry.name, url: result.entry.url} : row))
			}
		} catch (cause) {
			if (job.signal.aborted) return
			state.error = cause instanceof FeedError ? cause.message : "暂时无法读取"
			state.retry = Date.now() + Math.max(300, cause instanceof FeedError && cause.retryAfter || 0) * 1000
		} finally {
			if (jobs.get(id) === job) {
				jobs.delete(id)
				busy.delete(id)
				persist()
				pump()
			}
		}
	}
	function pump() {
		for (const entry of list.value) {
			if (!active || jobs.size >= 2 || typeof document !== "undefined" && document.hidden) return
			const id = subKey(entry)
			if (busy.has(id) && !jobs.has(id)) void read(entry)
		}
	}
	function refresh(force = false) {
		if (!active || !window.NoriFeed) return
		for (const {id, entry, state} of rows.value) {
			if (entry.paused) continue
			const interval = (entry.minutes ?? 30) * 60_000
			if (force || (state.error ? state.retry <= Date.now() : Date.now() - state.checked >= interval)) busy.add(id)
		}
		pump()
	}
	function leave() {
		active = false
		for (const job of jobs.values()) job.abort()
		jobs.clear()
		busy.clear()
	}
	return reactive({rows, items, list, unread, busy, error, add, remove, configure, move, mark, refresh, enter, leave})
}

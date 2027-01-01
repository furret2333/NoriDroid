import {useRadioSubscriptions} from "./useRadioSubscriptions"
import {computed, reactive, ref, shallowRef} from "vue"
import {
	blankCatalog, channelNames, channels, choiceChannels, loadBrowseState, loadCatalog, sameOrder,
	saveBrowseState, saveCatalog, type Lane, type ReadingPosition,
} from "../services/radio/catalog"
import {evergreenTopics, FeedError, fetchChannel, fetchReleases, mergeTopics, searchPodcasts, topicKey, type FeedChannel, type Topic} from "../services/radio/feed"
import {readTaste, saveTaste, recommendation, dailyPicks, noriPick, followed, tastes, type PreferenceList, type Taste} from "../services/radio/preferences"
import {createReadingLibrary} from "../services/radio/reading"

const lifetime = 30 * 60 * 1000
const errorText = (error: unknown) => error instanceof FeedError ? error.message : "暂时无法更新"
const matches = (item: Topic, term: string) =>
	[item.title, item.summary, item.category, item.source].some(value => value.toLowerCase().includes(term.toLowerCase()))

// 与电台会话同寿命。进入「逛逛」才加载目录，切页释放请求，保留已展示的列表和筛选。
export function useRadioFeed(interests: () => string[]) {
	const reading = createReadingLibrary()
	const subscriptions = useRadioSubscriptions()
	const taste = ref(readTaste())
	const undo = ref<Taste>()
	const browse = reactive(loadBrowseState())
	const catalog = ref(blankCatalog())
	const available = ref<FeedChannel[]>([])
	const fresh = reactive(new Set<FeedChannel>())
	const fetching = reactive(new Set<FeedChannel>())
	const query = ref("")
	const results = shallowRef<Topic[]>()
	const searching = ref(false)
	const notice = ref("")
	const storageError = ref("")
	const edition = shallowRef<Topic[]>([])
	// Only the releases endpoint accepts pages. Keep later pages out of the first-page cache.
	const extraReleases = shallowRef<Topic[]>([])
	const nextPage = ref(2)
	let paging: AbortController | undefined
	const loadingMore = ref(false)
	const canPage = computed(() => nextPage.value <= 10 && !taste.value.muted.includes("Godot 官方公告") && !query.value && browse.lane === "discover" &&
		!pending.value && fresh.has("godot") && catalog.value.godot.items.length > 0 && !fetching.has("godot"))
	function cancelPage() {
		paging?.abort()
		paging = undefined
		loadingMore.value = false
	}
	async function prefetch() {
		if (!canPage.value || paging) return
		const job = paging = new AbortController()
		loadingMore.value = true
		try {
			const batch = await fetchReleases(nextPage.value, job.signal)
			if (paging !== job || job.signal.aborted || !canPage.value) return
			const known = new Set([...edition.value, ...extraReleases.value].map(topicKey))
			const more = mergeTopics(batch).filter(item => !known.has(topicKey(item)))
			if (!more.length) nextPage.value = 11
			else {
				extraReleases.value = [...extraReleases.value, ...more]
				nextPage.value++
			}
		} catch (error) {
			if (!job.signal.aborted) {
				notice.value = "Godot 下一页 · " + errorText(error)
				nextPage.value = 11
			}
		} finally { if (paging === job) cancelPage() }
	}
	const current = computed(() => {
		const builtin = mergeTopics(available.value.flatMap(key => catalog.value[key].items), 300)
		return mergeTopics([...builtin, ...subscriptions.items], builtin.length + subscriptions.items.length)
	})
	const pending = computed(() => !sameOrder(current.value, edition.value))
	const now = ref(Date.now())
	const refreshJobs = new Map<FeedChannel, AbortController>()
	const waiting: (() => void)[] = []
	let readingSources = 0
	let searchJob: AbortController | undefined
	let initialized = false
	let readingList = false
	let timer: ReturnType<typeof setTimeout> | undefined
	let searchRetryAt = 0
	let searchPosition: ReadingPosition | undefined

	const status = computed(() => available.value.map(key => {
		const slot = catalog.value[key]
		return {
			key, name: channelNames[key], checked: slot.checked, updated: slot.updated,
			error: slot.failure, empty: slot.empty, cached: !!slot.items.length && !fresh.has(key),
			retryAt: slot.retryAt > now.value ? slot.retryAt : 0,
			loading: fetching.has(key),
		}
	}))
	const visible = computed(() => {
		if (results.value) return results.value
		const term = query.value.trim()
		const filter = (item: Topic) => !term || matches(item, term)
		if (browse.lane === "tracking") return reading.tracks.filter(filter)
		if (browse.lane === "saved") return reading.books.filter(filter)
		const list = [...edition.value, ...evergreenTopics].filter(filter)
		const main = recommendation(list, taste.value, interests(), browse.lane === "following", browse.chronological)
		if (term || browse.lane !== "discover" || !extraReleases.value.length) return main
		return [...main, ...recommendation(extraReleases.value, taste.value, interests(), false, browse.chronological)]
	})
	const daily = computed(() => dailyPicks(edition.value, taste.value, interests(), now.value))
	const pick = computed(() => noriPick(visible.value, taste.value.taste))
	function updateTaste(next: Taste, offerUndo = true) {
		try {
			saveTaste(next)
			undo.value = offerUndo ? taste.value : undefined
			taste.value = next
			return true
		} catch { storageError.value = "偏好未保存，请检查本机空间"; return false }
	}
	function toggle(group: PreferenceList, name: string) {
		const old = taste.value[group]
		const next = old.includes(name) ? old.filter(entry => entry !== name) : [...old, name].slice(-600)
		updateTaste({...taste.value, [group]: next})
	}
	function reason(item: Topic) {
		if (!item.url) return "本机常青选题，离线也能读。"
		if (item.subscription) return "来自你的电台订阅。"
		if (taste.value.follow.includes(item.source)) return "你关注了这个来源。"
		if (followed(item, taste.value, interests())) return "符合你关注的栏目或兴趣词。"
		if (taste.value.less.includes(item.category)) return "已降低此类的推荐顺序。"
		return browse.chronological ? "按原发布时间排列。" : "来自本次探索的公开来源。"
	}
	function readItem(item: Topic) {
		const key = topicKey(item)
		subscriptions.mark(key)
		if (taste.value.seen.includes(key)) return
		const previous = undo.value
		const mark = (keys: string[]) => [...keys.filter(k => k !== key), key].slice(-600)
		if (updateTaste({...taste.value, seen: mark(taste.value.seen)}, false) && previous) {
			undo.value = {...previous, seen: mark(previous.seen)}
		}
	}
	const enabled = () => channels.filter(k => !choiceChannels.includes(k) || taste.value.extra.includes(k))
	// 首页只看本机可用的选题，不启动订阅和目录请求。
	function highlights(): Topic[] {
		let list = edition.value
		if (!initialized) {
			try {
				const saved = loadCatalog()
				list = mergeTopics(enabled().flatMap(key => saved[key].items))
			} catch { /* 无缓存时展示本机选题 */ }
		}
		const picks = dailyPicks(list, taste.value, interests(), Date.now())
		return picks.length ? picks : recommendation(evergreenTopics, taste.value, interests(), false, false)
	}
	function switchChannel(key: FeedChannel) {
		if (!window.NoriFeed || !choiceChannels.includes(key)) return
		const old = taste.value.extra
		const extra = old.includes(key) ? old.filter(entry => entry !== key) : [...old, key]
		if (!updateTaste({...taste.value, extra}, false)) return
		available.value = enabled()
		if (extra.includes(key)) {
			if (Date.now() - catalog.value[key].checked >= lifetime || catalog.value[key].failure) void refresh([key])
		} else {
			refreshJobs.get(key)?.abort()
			refreshJobs.delete(key)
			fetching.delete(key)
		}
		applyUpdates()
	}
	function applyUpdates() {
		now.value = Date.now()
		if (!sameOrder(edition.value.filter(i => i.channel === "godot"), current.value.filter(i => i.channel === "godot"))) {
			cancelPage()
			extraReleases.value = []
			nextPage.value = 2
		}
		edition.value = current.value
		fresh.clear()
		for (const key of available.value) {
			const slot = catalog.value[key]
			if (received.has(key) && !slot.failure && !slot.empty) fresh.add(key)
		}
	}
	const received = new Set<FeedChannel>()
	function scheduleRetryClock() {
		clearTimeout(timer)
		now.value = Date.now()
		const next = Math.min(...available.value.map(key => catalog.value[key].retryAt).filter(t => t > now.value))
		if (Number.isFinite(next)) timer = setTimeout(scheduleRetryClock, Math.min(next - now.value + 100, 86400000))
	}
	function persist() {
		try {
			saveCatalog(catalog.value)
			storageError.value = ""
		} catch { storageError.value = "本机缓存未保存，当前仍可阅读" }
	}
	async function read(key: FeedChannel, freeze: boolean) {
		const slot = catalog.value[key]
		if (refreshJobs.has(key) || slot.retryAt > Date.now()) return
		const job = new AbortController()
		refreshJobs.set(key, job)
		fetching.add(key)
		// 保留首批五路同时加载。其余来源排队，给搜播客、打开讨论和 HN 子项留出桥接容量。
		if (readingSources >= 5) await new Promise<void>(resolve => waiting.push(resolve))
		else readingSources++
		try {
			if (job.signal.aborted) return
			const items = await fetchChannel(key, job.signal)
			if (job.signal.aborted) return
			slot.checked = Date.now()
			slot.failure = ""
			retries.delete(key)
			slot.retryAt = 0
			slot.empty = items.length === 0
			if (items.length) {
				// 排行与排期只展示本批快照，避免过期条目混进最新榜单。
				slot.items = ["hot", "v2ex", "hn", "bangumi"].includes(key)
					? mergeTopics(items) : mergeTopics([...slot.items, ...items])
				slot.updated = slot.checked
				received.add(key)
			}
		} catch (error) {
			if (job.signal.aborted) return
			slot.failure = errorText(error)
			retries.set(key, Date.now() + 300_000)
			slot.empty = false
			slot.retryAt = error instanceof FeedError && error.retryAfter
				? Date.now() + error.retryAfter * 1000 : 0
		} finally {
			const wake = waiting.shift()
			if (wake) wake()
			else readingSources--
			if (refreshJobs.get(key) === job) {
				refreshJobs.delete(key)
				fetching.delete(key)
				scheduleRetryClock()
				if ((!freeze && !readingList) || !pending.value) applyUpdates()
				if (slot.failure || slot.empty) fresh.delete(key)
				persist()
			}
		}
	}
	function refresh(keys = available.value) {
		if (keys.includes("godot")) cancelPage()
		const freeze = edition.value.length > 0
		return Promise.all(keys.map(key => read(key, freeze)))
	}
	const retries = new Map<FeedChannel, number>()
	let clock: ReturnType<typeof setTimeout> | undefined
	function tick() {
		clearTimeout(clock)
		if (typeof document === "undefined" || document.hidden) return
		now.value = Date.now()
		subscriptions.refresh()
		void refresh(available.value.filter(key => {
			const slot = catalog.value[key]
			return slot.failure ? (retries.get(key) || 0) <= now.value : now.value - slot.checked >= lifetime
		}))
		clock = setTimeout(tick, 60_000)
	}
	function enter() {
		subscriptions.enter()
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", tick)
			clearTimeout(clock)
			clock = setTimeout(tick, 60_000)
		}
		available.value = window.NoriFeed ? enabled() : ["tech", "music", "godot"]
		if (!initialized) {
			try { catalog.value = loadCatalog() } catch { storageError.value = "旧缓存无法读取，正在重新加载" }
			applyUpdates()
			initialized = true
		}
		scheduleRetryClock()
		void refresh(available.value.filter(key => {
			const slot = catalog.value[key]
			return slot.failure || Date.now() - slot.checked >= lifetime
		}))
	}
	function cancelSearch() {
		searchJob?.abort()
		searchJob = undefined
		searching.value = false
	}
	function leave() {
		clearTimeout(clock)
		if (typeof document !== "undefined") document.removeEventListener("visibilitychange", tick)
		subscriptions.leave()
		cancelPage()
		cancelSearch()
		clearTimeout(timer)
		for (const job of refreshJobs.values()) job.abort()
		refreshJobs.clear()
		fetching.clear()
		readingList = false
	}
	function resetSearch() {
		cancelSearch()
		results.value = undefined
		notice.value = ""
		searchPosition = undefined
	}
	function filter(text: string) {
		resetSearch()
		query.value = text
	}
	async function search() {
		const term = query.value.trim()
		if (!term) return
		resetSearch()
		if (searchRetryAt > Date.now()) {
			notice.value = "Apple 目录限流，请稍后重试"
			return
		}
		const job = searchJob = new AbortController()
		searching.value = true
		try {
			const found = await searchPodcasts(term, job.signal)
			if (searchJob === job) results.value = mergeTopics(found)
		} catch (error) {
			if (searchJob !== job) return
			if (error instanceof FeedError && error.retryAfter) searchRetryAt = Date.now() + error.retryAfter * 1000
			notice.value = errorText(error) + "，保留本地筛选结果"
		} finally {
			if (searchJob === job) {
				searchJob = undefined
				searching.value = false
			}
		}
	}
	function remember() {
		try { saveBrowseState(browse) } catch { storageError.value = "阅读位置未能保存" }
	}
	function setLane(lane: Lane) {
		resetSearch()
		query.value = ""
		browse.lane = lane
		remember()
	}
	function position() {
		return query.value ? searchPosition : browse.positions[browse.lane]
	}
	function savePosition(value?: ReadingPosition) {
		// 搜索词和联网检索结果仅在当前会话保留。
		if (query.value) searchPosition = value
		else {
			browse.positions[browse.lane] = value
			remember()
		}
	}
	function holdList() { readingList = true }
	return reactive({
		taste, pick, daily, highlights, subscriptions, reason, toggle, switchChannel, readItem, canUndo: computed(() => !!undo.value),
		undoPreference: () => { if (undo.value) updateTaste(undo.value, false) },
		toggleRead: () => updateTaste({...taste.value, hideRead: !taste.value.hideRead}),
		nextTaste: () => updateTaste({...taste.value, taste: (taste.value.taste + 1) % tastes.length}),
		browse, reading, query, visible, results, searching, notice, storageError, pending, fresh, status,
		canPage, prefetch, loadingMore, enter, leave, setLane, position, savePosition, refresh, applyUpdates, search, cancelSearch, resetSearch, filter, holdList,
	})
}

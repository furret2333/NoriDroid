import {computed, reactive, shallowReactive, shallowRef} from "vue"
import {evergreenTopics, mergeTopics, topicKey, type FeedReply, type Topic} from "./feed"

// 收藏存选题卡，追帖按主题单独提交。滚动时只需写当前帖的阅读记录。
const booksKey = "radio.reading.v1.books"
const trackPrefix = "radio.reading.v1.thread."
const maxBooks = 200
const maxTracks = 50
const maxMarks = 1200

type Anchor = {id: string; offset: number}
type Mark = [id: string, version: string, state: "known" | "seen" | "new" | "removed"]
interface Track {
	topic: Topic
	started: number
	hasBaseline: boolean
	marks?: Mark[]
	anchor?: Anchor
}
interface Changes {
	added: string[]
	edited: string[]
	removed: string[]
	first: boolean
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[1-9]\d{0,18}$/.test(id)

// 阅读库不留回复正文。位置、返回顺序和楼层变化不影响版本。
function version(text: string) {
	let a = 2166136261, b = 5381
	for (let i = 0; i < text.length; i++) {
		a = Math.imul(a ^ text.charCodeAt(i), 16777619)
		b = Math.imul(b, 33) ^ text.charCodeAt(i)
	}
	return (a >>> 0).toString(36) + "." + (b >>> 0).toString(36)
}

function card(item: Topic): Topic | undefined {
	if (item?.url === "") return evergreenTopics.find(topic => topic.title === item.title)
	const topic = mergeTopics([item])[0]
	if (topic) topic.summary = topic.summary.slice(0, 420)
	return topic
}

export function readTrack(raw: string, key: string): Track {
	const data: Track = JSON.parse(raw)
	const topic = card(data?.topic)
	const {started, hasBaseline, marks, anchor} = data
	if (topic?.channel !== "v2ex" || !validId(topic.id) || trackPrefix + topic.id !== key ||
		!Number.isFinite(started) || typeof hasBaseline !== "boolean") throw Error()
	const live = new Set<string>()
	if (marks !== undefined) {
		if (!Array.isArray(marks) || marks.length > maxMarks) throw Error()
		const ids = new Set<string>()
		for (const row of marks) {
			if (!Array.isArray(row) || row.length !== 3) throw Error()
			const [id, stamp, state] = row
			if (!validId(id) || ids.has(id) || typeof stamp !== "string" || !/^[a-z0-9]{1,7}\.[a-z0-9]{1,7}$/.test(stamp) ||
				!["seen", "known", "new", "removed"].includes(state)) throw Error()
			ids.add(id)
			if (state !== "removed") live.add(id)
		}
	} else if (hasBaseline) throw Error()
	if (anchor !== undefined && (!live.has(anchor?.id) || !Number.isFinite(anchor?.offset))) throw Error()
	return {topic, started, hasBaseline, marks, anchor: anchor && {id: anchor.id, offset: anchor.offset}}
}

function nextAnchor(track: Track, current: ReadonlyMap<string, string>) {
	const anchor = track.anchor
	if (!anchor || current.has(anchor.id)) return anchor
	const previous = track.marks ?? []
	const at = previous.findIndex(([id]) => id === anchor.id)
	for (let n = 1; n < previous.length; n++) {
		for (const row of [previous[at + n], previous[at - n]]) {
			if (row && current.has(row[0])) return {id: row[0], offset: 0}
		}
	}
}

export function createReadingLibrary() {
	const books = shallowRef<Topic[]>([])
	const savedKeys = computed(() => new Set(books.value.map(topicKey)))
	const threads = shallowReactive(new Map<string, Track>())
	const tracks = computed(() => [...threads.values()].sort((a, b) => b.started - a.started).map(item => item.topic))
	const error = shallowRef("")
	const damaged = new Set<string>()

	try {
		const raw = localStorage.getItem(booksKey)
		if (raw !== null) {
			const items = JSON.parse(raw)
			if (!Array.isArray(items) || items.length > maxBooks) throw Error()
			books.value = items.map((item: Topic) => {
				const topic = card(item)
				if (!topic) throw Error()
				return topic
			})
		}
	} catch {
		damaged.add(booksKey)
		error.value = "无法读取电台收藏，原记录已保留"
	}
	try {
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i)
			if (!key?.startsWith(trackPrefix)) continue
			try {
				const track = readTrack(localStorage.getItem(key) ?? "", key)
				threads.set(topicKey(track.topic), track)
			} catch {
				damaged.add(key)
				error.value = "部分追帖记录无法读取，原记录已保留"
			}
		}
	} catch {
		damaged.add(trackPrefix)
		error.value = "无法读取电台追帖，请检查本机存储"
	}

	// 写入成功后再发布到页面，避免收藏、未读和阅读位置看起来已保存。
	function write(key: string, value: unknown) {
		if (damaged.has(key) || (key.startsWith(trackPrefix) && damaged.has(trackPrefix))) {
			error.value = "无法读取旧记录，已停止覆盖"
			return false
		}
		try {
			if (value === null) localStorage.removeItem(key)
			else localStorage.setItem(key, JSON.stringify(value))
			error.value = ""
			return true
		} catch {
			error.value = "电台阅读记录未保存，请检查本机空间后重试"
			return false
		}
	}
	function put(track: Track) {
		if (!write(trackPrefix + track.topic.id, track)) return false
		threads.set(topicKey(track.topic), track)
		return true
	}
	const find = (topic: Topic) => threads.get(topicKey(topic))
	const isSaved = (topic: Topic) => savedKeys.value.has(topicKey(topic))
	function toggleSaved(item: Topic) {
		const topic = card(item)
		if (!topic) { error.value = "选题来源无法核对"; return }
		const key = topicKey(topic)
		const next = savedKeys.value.has(key)
			? books.value.filter(entry => topicKey(entry) !== key)
			: [topic, ...books.value]
		if (next.length > maxBooks) { error.value = "收藏已满，请先移除不需要的选题"; return }
		if (write(booksKey, next)) books.value = next
	}
	function toggleTrack(item: Topic) {
		const topic = card(item)
		if (topic?.channel !== "v2ex" || !validId(topic.id)) { error.value = "此选题暂不支持追帖"; return }
		if (find(topic)) {
			if (write(trackPrefix + topic.id, null)) threads.delete(topicKey(topic))
			return
		}
		if (threads.size >= maxTracks) { error.value = "追帖已满，请先取消不再关注的帖子"; return }
		put({topic, started: Date.now(), hasBaseline: false})
	}

	function updateThread(item: Topic, replies: readonly FeedReply[], complete: boolean, deleted: readonly string[] = []): Changes {
		const empty: Changes = {first: true, added: [], edited: [], removed: []}
		const topic = card(item)
		if (topic?.channel !== "v2ex") return empty
		const old = find(topic)
		if (!old) return empty
		const current = new Map<string, string>()
		for (const reply of replies) {
			if (reply.topicId !== topic.id || !validId(reply.id) || !reply.text) {
				complete = false
				continue
			}
			const stamp = version(reply.text)
			if (current.has(reply.id) && current.get(reply.id) !== stamp) complete = false
			current.set(reply.id, stamp)
		}
		if (topic.replyCount !== undefined && topic.replyCount !== current.size) complete = false
		const explicit = new Set(deleted.filter(validId))
		const previous = new Map(old.marks?.map(row => [row[0], row]))
		const changes: Changes = {first: old.marks === undefined, added: [], edited: [], removed: []}
		const marks: Mark[] = []
		for (const [id, stamp] of current) {
			const prior = previous.get(id)
			// 首次只拿到一页时，下一页中的陌生 ID 可能早已存在。
			const fresh = !prior && old.hasBaseline
			if (fresh) changes.added.push(id)
			if (prior && prior[1] !== stamp) changes.edited.push(id)
			const state = prior && prior[2] !== "removed" ? prior[2] : fresh ? "new" : "known"
			marks.push([id, stamp, state])
		}
		for (const [id, row] of previous) {
			if (current.has(id)) continue
			if (complete && !explicit.has(id) && row[2] !== "removed") changes.removed.push(id)
			// removed 仅表示完整快照中不可见，不能据此认定作者删除。
			// 保存消失的 ID，避免原回复重新可见时二次计新。
			marks.push(complete || explicit.has(id) ? [id, row[1], "removed"] : row)
		}
		if (marks.length > maxMarks) {
			error.value = "本帖回复超出本机记录容量，已保留上次进度"
			return empty
		}
		const live = new Map(marks.filter(row => row[2] !== "removed").map(([id, stamp]) => [id, stamp]))
		const anchor = nextAnchor(old, live)
		return put({...old, topic, marks, anchor, hasBaseline: old.hasBaseline || complete}) ? changes : empty
	}
	function markSeen(topic: Topic, ids: readonly string[]) {
		const old = find(topic)
		if (!old?.marks || !ids.length) return
		const shown = new Set(ids)
		let changed = false
		const marks = old.marks.map((row): Mark => {
			if (!shown.has(row[0]) || row[2] === "removed" || row[2] === "seen") return row
			changed = true
			return [row[0], row[1], "seen"]
		})
		if (changed) put({...old, marks})
	}
	function setAnchor(topic: Topic, id: string, offset: number) {
		const old = find(topic)
		if (!Number.isFinite(offset) || !old?.marks?.some(row => row[0] === id && row[2] !== "removed")) return
		if (old.anchor?.id === id && old.anchor.offset === offset) return
		put({...old, anchor: {id, offset}})
	}
	return reactive({
		books, tracks, error, isSaved, isTracked: (topic: Topic) => !!find(topic), toggleSaved, toggleTrack,
		updateThread, markSeen, setAnchor, anchor: (topic: Topic) => find(topic)?.anchor,
		unread: (topic: Topic) => find(topic)?.marks?.filter(row => row[2] === "new").map(row => row[0]) ?? [],
	})
}

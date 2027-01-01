import {computed, reactive, ref} from "vue"
import {canProduce, maskNames, restoreTape, segment, type Tape} from "../services/radio/materials"
import {topicKey, type FeedReply, type Topic} from "../services/radio/feed"
import {formats, type Format, type Minutes} from "../services/radio/program"

const key = "radio.draft.v1"
const blank = (): Tape => ({mode: "周末磁带", segments: [], note: "", redact: ""})
export function useRadioTape() {
	const draft = ref<Tape>(blank())
	const notice = ref("")
	const title = ref("")
	const open = ref(false)
	const stored = ref("")
	const indexOf = (item: Topic) => draft.value.segments.findIndex(row => row.key === topicKey(item))
	const usable = computed(() => canProduce(draft.value))
	const name = computed(() => maskNames(title.value.trim() || draft.value.mode + " · " +
		(draft.value.segments[0]?.topic.title || "写给 Nori"), draft.value.redact).slice(0, 120))
	function select(item: Topic, replies?: FeedReply[]) {
		notice.value = ""
		const index = indexOf(item)
		if (index >= 0 && !replies) return remove(index)
		if (index < 0 && draft.value.segments.length >= 6) { notice.value = "合辑最多选六条"; return }
		try {
			const row = segment(item, replies)
			if (index >= 0) draft.value.segments.splice(index, 1, row)
			else draft.value.segments.push(row)
			notice.value = "已选入合辑 · " + draft.value.segments.length + " 条"
		} catch { notice.value = "来源不可用，请重新选择" }
	}
	function remove(index: number) {
		draft.value.segments.splice(index, 1)
		notice.value = ""
	}
	function move(from: number, to: number) {
		const list = draft.value.segments
		if (from < 0 || from >= list.length || to < 0 || to >= list.length) return
		list.splice(to, 0, ...list.splice(from, 1))
	}
	function save(format: Format, minutes: Minutes) {
		try {
			if (!title.value.trim() && !draft.value.segments.length && !draft.value.note.trim()) {
				notice.value = "先选一条材料或写下附言"
				return
			}
			if (localStorage.getItem(key) && !window.confirm("替换上次保存的合辑草稿？")) return
			localStorage.setItem(key, JSON.stringify({draft: restoreTape(draft.value), title: title.value, format, minutes}))
			stored.value = name.value
			notice.value = "草稿已保存在这台设备"
		} catch { notice.value = "草稿没能保存，当前内容仍可编辑" }
	}
	function restore() {
		try {
			const value = JSON.parse(localStorage.getItem(key) || "null")
			if (!value) return
			const next = restoreTape(value.draft)
			if (!Object.prototype.hasOwnProperty.call(formats, value.format) || ![3, 8, 15].includes(value.minutes)) throw Error()
			const label = typeof value.title === "string" ? value.title.slice(0, 120) : ""
			if (!window.confirm("恢复「" + (label || next.mode) + "」的 " + next.segments.length + " 条选材与附言？会替换当前编辑内容。")) return
			draft.value = next
			title.value = label
			notice.value = "已恢复草稿，确认后再送出"
			open.value = true
			return {format: value.format as Format, minutes: value.minutes as Minutes}
		} catch { notice.value = "草稿无法读取，原记录已保留" }
	}
	function discard() {
		try {
			if (!window.confirm("清除当前合辑和本机草稿？已保存的节目不受影响。")) return
			localStorage.removeItem(key)
			stored.value = ""
			draft.value = blank()
			title.value = ""
			notice.value = "已清除合辑"
		} catch { notice.value = "未能清除草稿" }
	}
	function inspect() {
		try {
			const raw = localStorage.getItem(key)
			stored.value = raw ? "上次保存的草稿" : ""
		} catch { notice.value = "无法访问本机草稿" }
	}
	return reactive({draft, title, name, open, stored, notice, usable, indexOf, select, remove, move, save, restore, discard, inspect})
}

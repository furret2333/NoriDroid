import {computed, ref, shallowRef} from "vue"
import {commitContinuation, continuationLine, readContinuation, type ContinuationSnapshot} from "../services/chat/continuation"
import {loadChat, loadSettings} from "../services/chat"
import {quietState} from "../services/chat/quiet"
import {readSilence} from "../services/chat/replyStyle"

/** 只在打开书签时取共享文件。草稿留在房间内，不进入主聊天或悬浮聊天的输入框。 */
export function useStudyBookmark() {
	const base = shallowRef<ContinuationSnapshot>()
	const draft = ref("")
	const error = ref("")
	const changed = ref(false)
	const unreadable = ref(false)
	const invitation = ref("")
	const confirm = ref<"replace" | "remove" | "discard" | "">("")
	const dirty = computed(() => draft.value !== (base.value?.note ?? ""))
	const ready = computed(() => !!base.value && !unreadable.value && !changed.value)
	const canSave = computed(() => ready.value && !!draft.value.trim() && draft.value.trim() !== base.value?.note)

	function refresh() {
		invitation.value = ""
		confirm.value = ""
		const state = readContinuation()
		unreadable.value = "error" in state
		if ("error" in state) {
			error.value = state.error
			return
		}
		const conflict = dirty.value && state.raw !== base.value?.raw && state.note !== draft.value.trim()
		if (!dirty.value || state.note === draft.value.trim()) draft.value = state.note ?? ""
		changed.value = dirty.value && (conflict || changed.value) && draft.value !== (state.note ?? "")
		base.value = state
		try {
			const quiet = quietState(loadChat(false))
			const cfg = loadSettings()
			const hour = new Date().getHours()
			const held = cfg.quietMode === "manual" ? cfg.quietOn : cfg.quietMode === "auto" && (hour >= 23 || hour < 8)
			if (!held && !readSilence() && !quiet.quietUntil && !quiet.remindersUntil && !quiet.quietGoals?.length && !dirty.value) {
				invitation.value = continuationLine(state)
			}
		} catch { /* 读不到共享历史时只显示书签本身。 */ }
		error.value = ""
	}

	function setStatus(status: "active" | "shelved" | "ended") {
		if (!base.value?.note || dirty.value || !ready.value) return
		const result = commitContinuation(base.value, status === "ended" ? null : base.value.note, status)
		refresh()
		if (result.status !== "ok") error.value = result.status === "conflict" ? "书签刚被修改，请核对后重试。" : "状态未保存，请重试。"
	}

	function resolveConflict(useNew: boolean) {
		if (useNew) draft.value = base.value?.note ?? ""
		changed.value = false
		error.value = ""
	}

	function save(remove = false): boolean {
		if (!base.value || !ready.value || (remove ? !base.value.note : !canSave.value)) return false
		if (remove && dirty.value) return false
		if (base.value.note && confirm.value !== (remove ? "remove" : "replace")) {
			confirm.value = remove ? "remove" : "replace"
			return false
		}
		confirm.value = ""
		const result = commitContinuation(base.value, remove ? null : draft.value)
		if (result.status === "conflict") {
			refresh()
			if (!unreadable.value && !changed.value) error.value = "另一窗口已修改书签。已显示最新内容。"
			return false
		}
		if (result.status !== "ok") {
			error.value = result.status === "invalid" ? "请留一句 1 到 500 字的留言。" : "未能保存。请检查存储后重试。"
			return false
		}
		base.value = result.snapshot
		draft.value = result.snapshot.note ?? ""
		error.value = ""
		return true
	}
	return {base, draft, error, changed, unreadable, confirm, dirty, ready, canSave, refresh, resolveConflict, save, invitation, setStatus}
}

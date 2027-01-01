import {ref, type Ref} from "vue"

export function useHistoryHeight(open: Ref<boolean>, toggle: () => void) {
	const level = ref(0)
	const labels = ["短记录", "半屏", "全屏"]
	let start: {y: number; id: number} | undefined
	let dragged = false
	function begin(e: PointerEvent) {
		if (!e.isPrimary || e.button !== 0) return
		dragged = false
		start = {id: e.pointerId, y: e.clientY}
		;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
	}
	function finish(e: PointerEvent) {
		if (!start || start.id !== e.pointerId) return
		const dy = start.y - e.clientY
		start = undefined
		if (Math.abs(dy) < 20) return
		dragged = true
		const steps = Math.max(1, Math.round(Math.abs(dy) / (window.innerHeight * .22)))
		const next = (open.value ? level.value : -1) + Math.sign(dy) * steps
		level.value = Math.max(0, Math.min(next, 2))
		if (open.value !== (next >= 0)) toggle()
	}
	function click(e: MouseEvent) {
		if (!dragged || !e.detail) toggle()
		dragged = false
	}
	return {level, labels, begin, finish, click, cancel: () => { start = undefined }}
}

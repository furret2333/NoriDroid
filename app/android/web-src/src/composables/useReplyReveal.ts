import {onBeforeUnmount, ref, watch} from "vue"

/** Only the painted prefix is paced. Transport, speech and persistence keep the complete reply. */
export function useReplyReveal(text: () => string, streaming: () => boolean, identity?: () => unknown) {
	const visible = ref(text())
	const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
	let frame = 0
	let target = visible.value
	let previousTime = 0
	const finish = () => {
		cancelAnimationFrame(frame)
		frame = 0
		visible.value = target
	}
	const paint = (time: number) => {
		const elapsed = Math.max(1, Math.min(5, (time - previousTime) / 16))
		previousTime = time
		const remaining = target.length - visible.value.length
		let end = visible.value.length + Math.ceil(Math.max(1, remaining / 5) * elapsed)
		// Keep a supplementary character (including emoji) intact at the reveal boundary.
		if (end < target.length && /[\uDC00-\uDFFF]/.test(target[end])) end++
		visible.value = target.slice(0, end)
		frame = visible.value === target ? 0 : requestAnimationFrame(paint)
	}
	watch([text, streaming, identity ?? (() => null)], ([next, active, key], [, , oldKey]) => {
		target = next
		if (!active || reduced.matches || document.hidden) { finish(); return }
		if (key !== oldKey || !next.startsWith(visible.value)) visible.value = ""
		if (!frame && visible.value !== next) {
			previousTime = performance.now()
			frame = requestAnimationFrame(paint)
		}
	})
	const syncPreference = () => { if (document.hidden || reduced.matches) finish() }
	document.addEventListener("visibilitychange", syncPreference)
	reduced.addListener(syncPreference)
	onBeforeUnmount(() => {
		cancelAnimationFrame(frame)
		document.removeEventListener("visibilitychange", syncPreference)
		reduced.removeListener(syncPreference)
	})
	return visible
}

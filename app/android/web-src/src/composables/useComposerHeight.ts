import {onMounted, onBeforeUnmount, watch, type Ref} from "vue"

/** 高度适应换行和横竖屏变化。上限由当前窗口的样式决定。 */
export function useComposerHeight(field: Ref<HTMLTextAreaElement | null>, draft: Ref<string>) {
	const fit = () => {
		const el = field.value
		if (!el || !el.clientWidth) return
		el.style.height = "auto"
		el.style.height = (el.scrollHeight + 2) + "px"
	}
	let observer: ResizeObserver | undefined
	let width = 0
	watch(draft, fit, {flush: "post"})
	watch(field, (element, previous) => {
		if (previous) observer?.unobserve(previous)
		if (element) { observer?.observe(element); fit() }
	}, {flush: "post"})
	onMounted(() => {
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(([entry]) => {
				if (entry?.contentRect.width === width) return
				width = entry?.contentRect.width ?? 0
				fit()
			})
			if (field.value) observer.observe(field.value)
		}
		fit()
	})
	onBeforeUnmount(() => observer?.disconnect())
}

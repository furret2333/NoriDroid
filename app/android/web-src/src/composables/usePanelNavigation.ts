import {computed, nextTick, ref, type Ref, watch} from "vue"

/** 面板只保留来源与视口，表单仍由各页面持有。 */
export function usePanelNavigation<P extends string>(panel: Ref<P>, stage: P) {
	const sheetBody = ref<HTMLElement | null>(null)
	const sources: {page: P; top: number; focus: Element | null}[] = []
	const depth = ref(0)
	const settingsMounted = computed(() => panel.value === "settings" || (depth.value > 0 && sources.some(s => s.page === "settings")))
	watch(panel, (page, prev) => {
		const target = sources.findIndex(s => s.page === page)
		const restore = target >= 0 ? sources[target] : undefined
		if (!page) sources.length = 0
		else if (restore) sources.splice(target)
		else if (prev) sources.push({page: prev, top: sheetBody.value?.scrollTop ?? 0, focus: document.activeElement})
		depth.value = sources.length
		void nextTick(() => {
			if (panel.value !== page || !sheetBody.value) return
			const body = sheetBody.value
			body.scrollTop = restore?.top ?? 0
			if (restore?.focus instanceof HTMLElement && restore.focus.isConnected) restore.focus.focus({preventScroll: true})
			if (prev && page && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
				body.animate?.([{opacity: .5, transform: "translateX(" + (restore ? -14 : 22) + "px)"}, {opacity: 1, transform: "none"}], {duration: 260, easing: "ease-out"})
			}
		})
	}, {flush: "sync"})
	function backPanel() { panel.value = sources[sources.length - 1]?.page ?? stage }
	return {sheetBody, depth, settingsMounted, backPanel}
}

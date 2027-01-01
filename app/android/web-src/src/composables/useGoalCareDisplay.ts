import {onBeforeUnmount, onMounted, type Ref} from "vue"
import type {GoalCareReceipt} from "../services/memory/context"

const questionVisible = (element: HTMLElement, question: string): boolean => {
	const nodes: Text[] = []
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
	for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
	const text = nodes.map(node => node.data).join("")
	const index = text.indexOf(question)
	if (index < 0 || !/(?:^|[。！？!?\n])\s*$/.test(text.slice(0, index))) return false
	const range = document.createRange()
	let offset = 0
	for (const node of nodes) {
		const end = offset + node.length
		if (offset <= index && index < end) range.setStart(node, index - offset)
		if (offset < index + question.length && index + question.length <= end) {
			range.setEnd(node, index + question.length - offset)
			break
		}
		offset = end
	}
	let left = 0, top = 0, right = window.innerWidth, bottom = window.innerHeight
	for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
		const style = window.getComputedStyle(parent)
		if (style.visibility !== "visible" || Number(style.opacity) === 0) return false
		if (style.overflowX === "visible" && style.overflowY === "visible") continue
		const box = parent.getBoundingClientRect()
		if (style.overflowX !== "visible") { left = Math.max(left, box.left); right = Math.min(right, box.right) }
		if (style.overflowY !== "visible") { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom) }
	}
	const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
	return rects.length > 0 && rects.every(rect =>
		rect.left >= left - 1 && rect.right <= right + 1 && rect.top >= top - 1 && rect.bottom <= bottom + 1)
}

/** A receipt belongs to one live reply. Check the revealed text after a frame could paint it. */
export const useGoalCareDisplay = (root: Readonly<Ref<HTMLElement | null>>, blocked = () => false) => {
	let active: {id: string; receipt: GoalCareReceipt} | undefined
	let observer: MutationObserver | undefined
	let frame = 0
	const clear = (): void => {
		active = undefined
		observer?.disconnect()
		cancelAnimationFrame(frame)
		frame = 0
	}
	const paused = () => document.hidden || window.__noriAppPaused === true
	const check = (): void => {
		if (!active || frame || paused()) return
		frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				frame = 0
				if (!active || paused() || blocked()) return
				const {id, receipt} = active
				const elements = root.value?.querySelectorAll<HTMLElement>("[data-goal-reply-id]") ?? []
				if (![...elements].some(el => el.dataset.goalReplyId === id && questionVisible(el, receipt.question))) return
				clear()
				receipt.confirm()
			})
		})
	}
	const track = (id: string, receipt: GoalCareReceipt): void => {
		clear()
		if (paused() || !root.value) return
		active = {id, receipt}
		observer ??= new MutationObserver(check)
		observer.observe(root.value, {subtree: true, childList: true, characterData: true})
		check()
	}
	const visibilityChanged = () => { if (paused()) clear() }
	onMounted(() => {
		document.addEventListener("visibilitychange", visibilityChanged)
		window.addEventListener("nori-app-pause", clear)
		window.addEventListener("pagehide", clear)
		window.addEventListener("scroll", check, true)
		window.addEventListener("resize", check)
	})
	onBeforeUnmount(() => {
		clear()
		document.removeEventListener("visibilitychange", visibilityChanged)
		window.removeEventListener("nori-app-pause", clear)
		window.removeEventListener("pagehide", clear)
		window.removeEventListener("scroll", check, true)
		window.removeEventListener("resize", check)
	})
	return {track, clear, check}
}

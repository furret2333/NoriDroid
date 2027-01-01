import {onBeforeUnmount, ref, watch, type Ref} from "vue"
import {createStudyPose} from "../services/live2d/studyPose"

type StudyHooks = Window & {
	__noriBeforePhysics?: () => void
	__noriModelCanvas?: {w: number; h: number}
	__noriHasParam?: (id: string) => boolean
	__noriSetParam?: (id: string, value: number) => void
	__noriHitTest?: (x: number, y: number) => {hit: boolean}
}

/** 只借用已挂载的画布。房间的裁剪和临时布局随容器一起移除。 */
export function useStudyReader(canvas: Readonly<Ref<HTMLCanvasElement | null>>, modelId: Readonly<Ref<string>>, active: (value: boolean) => void) {
	const seat = ref<HTMLElement>()
	const visible = ref(false)
	const media = window.matchMedia("(prefers-reduced-motion: reduce)")
	const reduced = ref(media.matches)
	const update = () => { reduced.value = media.matches }
	media.addListener(update)
	onBeforeUnmount(() => media.removeListener(update))

	const hooks = window as StudyHooks
	let pose: ReturnType<typeof createStudyPose> | undefined
	watch([seat, canvas, reduced, modelId], ([host, cv, reduce, id], _, cleanup) => {
		const parent = cv?.parentElement
		const size = hooks.__noriModelCanvas
		const write = hooks.__noriSetParam
		if (!host || !cv || !parent || reduce || hooks.__noriBeforePhysics || !write || !hooks.__noriHitTest) return
		// 按两套模型各自的原始画幅校验。换版或参数不全时保留插画。
		const classic = id === "Nori"
		if (!classic && id !== "ARGNori") return
		if (size?.w !== 1 || !Number.isFinite(size.h) || Math.abs(size.h - (classic ? 1.7511 : 1.8611)) > .005) return
		const reader = createStudyPose(Math.random, classic)
		if (!Object.keys(reader.frame(performance.now())).every(id => hooks.__noriHasParam?.(id))) return
		let frames = 0
		const draw = () => {
			try {
				for (const [id, value] of Object.entries(reader.frame(performance.now()))) write(id, value)
				// 等待库的 ResizeObserver 和第一张有效画面，避免露出主舞台姿态。
				if (!visible.value && ++frames >= 3 && window.__noriVisibleBounds?.()) {
					visible.value = true
					window.clearTimeout(timeout)
				}
			} catch { stop() }
		}
		const stop = () => {
			if (hooks.__noriBeforePhysics !== draw) return
			delete hooks.__noriBeforePhysics
			window.clearTimeout(timeout)
			cv.removeEventListener("webglcontextlost", stop)
			pose = undefined
			visible.value = false
			if (cv.parentElement === host) parent.appendChild(cv)
			active(false)
		}
		const checkStart = () => {
			if (document.hidden || window.__noriAppPaused) timeout = window.setTimeout(checkStart, 4000)
			else stop()
		}
		let timeout = window.setTimeout(checkStart, 4000)
		cleanup(stop)
		pose = reader
		hooks.__noriBeforePhysics = draw
		cv.addEventListener("webglcontextlost", stop)
		// 竖屏时人物只占屏幕的一小块。为高密度屏保留像素，沿用全局渲染倍率与省电档。
		const scale = window.__noriRenderScale ?? 1
		const detail = scale >= 1 ? Math.max(1, Math.min(1.75, window.devicePixelRatio / scale)) : 1
		host.style.setProperty("--detail", String(detail))
		host.appendChild(cv)
		active(true)
	}, {flush: "post"})

	function respond(event: MouseEvent) {
		const cv = canvas.value
		if (!visible.value || !cv || !pose) return false
		if (event.detail) {
			const rect = cv.getBoundingClientRect()
			if (!rect.width || !rect.height) return false
			const x = (event.clientX - rect.left) * cv.clientWidth / rect.width
			const y = (event.clientY - rect.top) * cv.clientHeight / rect.height
			if (!hooks.__noriHitTest?.(x, y)?.hit) return false
		}
		pose.tap()
		return true
	}
	return {seat, visible, respond}
}

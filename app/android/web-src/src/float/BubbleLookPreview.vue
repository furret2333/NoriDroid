<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref} from "vue"
import {drawSelection, whole, type Area} from "../services/look"

const props = defineProps<{image: string}>()
const emit = defineEmits<{failed: []}>()
const canvas = ref<HTMLCanvasElement>()
const source = new Image()
const tool = ref<"mask" | "crop">("mask")
const ready = ref(false)
const dragging = ref(false)
let crop = whole()
let masks: Area[] = []
let lastGlance = -Infinity
function glance(x: number, y: number, settled = false) {
	if (!settled && performance.now() - lastGlance < 66) return
	lastGlance = performance.now()
	const host = window as Window & {BubbleWindow?: {followPreview?(x: number, y: number): void}}
	host.BubbleWindow?.followPreview?.(x / window.innerWidth, y / window.innerHeight)
}
let start: {x: number; y: number; id: number} | undefined

function paint() {
	if (canvas.value && source.naturalWidth) drawSelection(source, crop, masks, canvas.value)
}
function reset() {
	crop = whole()
	masks = []
	cancel()
}
function point(event: PointerEvent) {
	const box = canvas.value!.getBoundingClientRect()
	const clamp = (v: number) => Math.max(0, Math.min(1, v))
	return {x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height)}
}
function begin(event: PointerEvent) {
	if (!ready.value || start || !event.isPrimary) return
	canvas.value!.setPointerCapture(event.pointerId)
	start = {...point(event), id: event.pointerId}
	dragging.value = true
	glance(event.clientX, event.clientY)
}
function cancel() {
	start = undefined
	dragging.value = false
	paint()
}
function move(event: PointerEvent, done = false) {
	if (!start || start.id !== event.pointerId) return
	const end = point(event)
	const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y)
	const width = Math.abs(start.x - end.x), height = Math.abs(start.y - end.y)
	const output = canvas.value!
	if (!done) {
		glance(event.clientX, event.clientY)
		paint()
		const ctx = output.getContext("2d")!
		ctx.strokeStyle = "#50ffe2"
		ctx.lineWidth = 4
		ctx.strokeRect(x * output.width, y * output.height, width * output.width, height * output.height)
		return
	}
	if (width * output.width >= 2 && height * output.height >= 2) {
		const rect = output.getBoundingClientRect()
		glance(rect.left + rect.width * (x + width / 2), rect.top + rect.height * (y + height / 2), true)
		const area = {x: crop.x + x * crop.width, y: crop.y + y * crop.height,
			width: width * crop.width, height: height * crop.height}
		if (tool.value === "mask") masks.push(area)
		else crop = area
	}
	cancel()
}
onMounted(() => {
	source.onload = () => { paint(); ready.value = true }
	source.onerror = () => emit("failed")
	source.src = props.image
})
onBeforeUnmount(() => {
	source.onload = source.onerror = null
	source.removeAttribute("src")
	if (canvas.value) canvas.value.width = 0
})
defineExpose({jpeg: () => ready.value && !dragging.value ? canvas.value?.toDataURL("image/jpeg", .76) : ""})
</script>

<template>
	<div class="look-image">
		<canvas ref="canvas" aria-label="发送预览，拖动框选" @pointerdown="begin" @pointermove="move"
			@pointerup="move($event, true)" @pointercancel="cancel" />
	</div>
	<div class="look-tools">
		<button :aria-pressed="tool === 'mask'" @click="tool = 'mask'">拖动打码</button>
		<button :aria-pressed="tool === 'crop'" @click="tool = 'crop'">框选裁剪</button>
		<button @click="reset">重置</button>
	</div>
</template>

<style scoped>
.look-image { display:flex; flex:1; min-height:95px; justify-content:center; align-items:center; background:#090f1e; border-radius:9px; overflow:hidden; }
canvas { max-width:100%; max-height:100%; touch-action:none; }
.look-tools { display:flex; gap:4px; justify-content:center; }
button[aria-pressed=true] { color:#91f5de; background:#21444d; }
</style>

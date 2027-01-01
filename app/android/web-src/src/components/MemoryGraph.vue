<template>
	<section class="memory-graph" :aria-label="title">
		<header><strong>{{ title }}</strong><span>{{ stars.length }} {{ mode === "topics" ? "个主题" : "条记录" }}</span></header>
		<div ref="plot" class="star-plot" :class="{dragging, dense}" tabindex="0" aria-label="3D 星图，拖动或使用方向键旋转"
			@pointerdown="startDrag" @pointermove="moveDrag" @pointerup="endDrag" @pointercancel="endDrag"
			@lostpointercapture.self="endDrag" @pointerleave="leavePlot" @click.capture="guardClick"
			@keydown.left.prevent="rotate(-.2, 0)" @keydown.right.prevent="rotate(.2, 0)"
			@keydown.up.prevent="rotate(0, -.2)" @keydown.down.prevent="rotate(0, .2)">
			<svg class="field" viewBox="0 0 360 210" preserveAspectRatio="none" aria-hidden="true">
				<defs>
					<linearGradient :id="tideId" x2=".84" y2="1" gradientUnits="objectBoundingBox">
						<stop stop-color="#6286fa"/><stop offset=".45" stop-color="#5edfd8"/><stop offset="1" stop-color="#28637e"/>
					</linearGradient>
				</defs>
				<g class="tide" :stroke="'url(#' + tideId + ')'" fill="none">
					<path v-for="(line, index) in tideLines" :key="index" :d="line" />
				</g>
				<path v-for="link in connections" :key="link.id" :class="mode === 'topics' ? 'constellation' : 'relation'" :d="link.path" />
			</svg>
			<button v-for="(star, index) in stars" :key="star.id" type="button" class="star-node"
				:class="{fresh: !!star.fresh, 'label-behind': dense && !foreground.has(positions[index]!)}"
				:data-kind="star.kind" :style="starStyle(positions[index]!)" :aria-label="star.label"
				@click="$emit('open', star.id)">
				<i class="star-target" aria-hidden="true"><i class="star-light"></i></i>
				<span class="star-label">{{ star.title }}</span>
			</button>
		</div>
		<footer>
			<span>拖动旋转</span>
			<button type="button" class="star-reset" @click="resetView">重置视角</button>
		</footer>
	</section>
</template>

<script setup lang="ts">
import {computed, ref, useId} from "vue"
import {constellationLinks, projectStars, starCurve, starPoints, type StarPosition} from "./memoryStarProjection"

export interface MapStar {
	id: string
	title: string
	label: string
	kind: "topic" | "summary" | "memory"
	fresh?: boolean
	relatedSummaries?: readonly string[]
}
const props = defineProps<{title: string; mode: "topics" | "records"; stars: readonly MapStar[]}>()
defineEmits<{open: [id: string]}>()

const initialCamera = {yaw: .28, pitch: -.12}
const camera = ref({...initialCamera})
const points = computed(() => starPoints(props.stars.length))
const positions = computed(() => projectStars(points.value, camera.value))
const dense = computed(() => props.stars.length > 16)
const foreground = computed(() => new Set([...positions.value].sort((a, b) => b.depth - a.depth).slice(0, 8)))
const tideId = "memory-tide-" + useId()
const links = computed<[number, number][]>(() => {
	if (props.mode === "topics") return constellationLinks(points.value)
	const indices = new Map(props.stars.map((star, index) => [star.id, index]))
	return props.stars.flatMap((star, index) => (star.relatedSummaries ?? []).flatMap(id => {
		const start = indices.get(id)
		return start === undefined ? [] : [[start, index] as [number, number]]
	}))
})
const connections = computed(() => links.value.map(([start, end]) => ({
	id: start + "/" + end,
	path: starCurve(positions.value[start]!, positions.value[end]!),
})))
const starStyle = (position: StarPosition) => ({
	left: position.x + "%", top: position.y + "%",
	zIndex: Math.round((position.depth + 1) * 50) + 1,
	"--star-scale": position.scale,
	"--star-glow": .72 + (position.depth + 1) * .14,
})

const plot = ref<HTMLElement>()
const dragging = ref(false)
let drag: {id: number; x: number; y: number} | undefined
let suppressClick = false
const rotate = (yaw: number, pitch: number) => {
	camera.value = {yaw: (camera.value.yaw + yaw) % (Math.PI * 2), pitch: (camera.value.pitch + pitch) % (Math.PI * 2)}
}
const resetView = () => { camera.value = {...initialCamera} }
const startDrag = (event: PointerEvent) => {
	if (drag || !event.isPrimary || event.button !== 0) return
	drag = {id: event.pointerId, x: event.clientX, y: event.clientY}
	suppressClick = false
}
const moveDrag = (event: PointerEvent) => {
	if (drag?.id !== event.pointerId) return
	const dx = event.clientX - drag.x, dy = event.clientY - drag.y
	if (!dragging.value) {
		if (Math.hypot(dx, dy) < 6) return
		dragging.value = true
		suppressClick = true
		plot.value?.setPointerCapture(event.pointerId)
	}
	rotate(dx * .012, -dy * .012)
	drag.x = event.clientX
	drag.y = event.clientY
}
const endDrag = (event: PointerEvent) => {
	if (drag?.id !== event.pointerId) return
	drag = undefined
	dragging.value = false
}
const leavePlot = (event: PointerEvent) => {
	if (!dragging.value) endDrag(event)
}
const guardClick = (event: MouseEvent) => {
	if (!suppressClick || event.detail === 0) return
	event.preventDefault()
	event.stopPropagation()
}
</script>

<script lang="ts">
// The original Data Sea wireframe is scenery, independent of the projected record links.
const tidePoint = (column: number, row: number) => {
	const depth = row / 18
	const x = 180 + (column - 22) * (8 + depth * 5)
	const crest = Math.sin(x / 80 + depth * 2.6) * 15 + Math.cos(x / 56 - depth * 1.7) * 8
	return `${x.toFixed(1)},${(145 + depth ** 1.6 * 72 + crest).toFixed(1)}`
}
const tideLines = [
	...Array.from({length: 19}, (_, r) => Array.from({length: 45}, (_, c) => tidePoint(c, r))),
	...Array.from({length: 45}, (_, c) => Array.from({length: 19}, (_, r) => tidePoint(c, r))),
].map(points => "M" + points.join(" L"))
</script>

<style scoped>
.memory-graph {
	overflow: hidden; min-width: 0; color: #e8fcff; border-radius: 14px; border: 1px solid #34586d;
	background: radial-gradient(ellipse at 25% 80%, #183b57, transparent 60%), radial-gradient(ellipse at 80% 65%, #123e46, transparent 65%), #0b1b30;
}
header, footer { display: flex; align-items: center; gap: 8px; }
header, footer { justify-content: space-between; padding: 10px 14px; color: #b7cad7; font-size: 11px; }
header strong { color: #e8fcff; font-size: 15px; letter-spacing: .08em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header span, footer span { flex-shrink: 0; }
.star-plot {
	position: relative; isolation: isolate; height: clamp(270px, 49dvh, 460px); overflow: hidden; touch-action: none;
	user-select: none; cursor: grab;
	background-image: radial-gradient(#6694a544 .7px, transparent .9px); background-size: 16px 16px;
}
.star-plot.dragging, .star-plot.dragging button { cursor: grabbing; }
.field { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.tide { opacity: .46; stroke-width: .6; }
.relation, .constellation { fill: none; stroke: #8fe7df; stroke-width: 1.35; vector-effect: non-scaling-stroke; }
.constellation { opacity: .65; }
.dense .constellation { opacity: .35; }
.star-node {
	position: absolute; transform: translate(-50%, -22px) scale(var(--star-scale)); transform-origin: 50% 22px;
	z-index: 1; display: grid; justify-items: center; width: min(26%, 150px); min-width: 44px;
	padding: 0; background: transparent; border: 0; color: #f5fcff; font: inherit; cursor: pointer;
}
.star-target { width: 44px; height: 44px; display: grid; place-items: center; }
.star-light {
	width: 9px; height: 9px; background: #ffd494; border: 2px solid #483b36; border-radius: 50%;
	box-shadow: 0 0 0 1px #f9db9fbd, 0 0 12px #edae635c; opacity: var(--star-glow);
}
.star-node:not([data-kind="memory"]) .star-light {
	border-radius: 2px; width: 14px; height: 14px; transform: rotate(45deg);
	background: #92fff0; border: 3px solid #194654; box-shadow: 0 0 0 1px #71e4df, 0 0 0 5px #42dedc19, 0 0 22px #46d9cd82;
}
.star-node.fresh .star-light {
	animation: star-fresh-pulse 2.4s ease-in-out infinite;
}
@keyframes star-fresh-pulse {
	0%, 100% { filter: brightness(1); }
	50% { filter: brightness(1.42) drop-shadow(0 0 6px #92fff0); }
}
@media (prefers-reduced-motion: reduce) {
	.star-node.fresh .star-light { animation: none; }
}
.star-label {
	margin-top: -7px; color: #eaf7fc; font-size: 12px; font-weight: 500; line-height: 1.4;
	display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere;
	text-shadow: 0 1px 4px #041221, 0 0 6px #031427; pointer-events: none;
}
.star-node:not([data-kind="memory"]) .star-label { font-size: 15px; font-weight: 700; }
.star-node.label-behind:not(:hover):not(:focus-visible) { width: 44px; }
.star-node.label-behind:not(:hover):not(:focus-visible) .star-label { display: none; }
.star-node:focus-visible, .star-plot:focus-visible { outline: 2px solid #fff; outline-offset: -2px; border-radius: 8px; }
footer { min-height: 32px; padding-block: 3px; background: #0a1928aa; }
footer button { min-width: 36px; min-height: 36px; background: transparent; border: 0; color: #c5ffff; font: inherit; }
.star-reset { padding-inline: 8px; }
</style>

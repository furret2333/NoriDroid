<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref} from "vue"
import {timeSlotLabel, type FormatTone} from "../services/radio/program"

const props = withDefaults(defineProps<{
	playing?: boolean
	buffering?: boolean
	freq?: string
	callsign?: string
	subtitle?: string
	tone?: FormatTone
}>(), {
	playing: false,
	buffering: false,
	freq: "98.4",
	callsign: "",
	subtitle: "",
	tone: "cyan",
})

const booth = ref<HTMLElement>()
const slot = computed(() => timeSlotLabel())
const displayCallsign = computed(() => props.callsign || slot.value.slot)
const statusText = computed(() => props.playing ? "ON AIR" : props.buffering ? "TUNING" : "FM LIVE")

let cleanup: (() => void) | undefined
onMounted(() => {
	const box = booth.value!
	const stage = box.closest<HTMLElement>(".stage-root")
	const host = stage?.querySelector<HTMLElement>(".l2d-host")
	const scroll = box.closest(".radio-page")
	if (!stage || !host || !scroll) return
	const fit = () => {
		const rect = box.getBoundingClientRect()
		const viewport = stage.getBoundingClientRect()
		if (!viewport.height || !viewport.width) return
		const scale = Math.min((rect.height - 8) / viewport.height, (rect.width - 8) / viewport.width)
		host.style.setProperty("--radio-fit", String(scale))
		host.style.setProperty("--radio-x", (rect.left - viewport.left + (rect.width - viewport.width * scale) / 2) + "px")
		host.style.setProperty("--radio-y", (rect.top - viewport.top + 4) + "px")
	}
	const observer = new ResizeObserver(fit)
	observer.observe(box)
	observer.observe(stage)
	scroll.addEventListener("scroll", fit, {passive: true})
	fit()
	cleanup = () => {
		observer.disconnect()
		scroll.removeEventListener("scroll", fit)
		for (const key of ["--radio-fit", "--radio-x", "--radio-y"]) host.style.removeProperty(key)
	}
})
onUnmounted(() => cleanup?.())
</script>

<template>
<div ref="booth" class="booth" :class="[`tone-${tone}`, {live: playing, tuning: buffering}]" aria-label="主播窗">
	<div class="booth-top">
		<span class="booth-tag">STUDIO 01 · FM {{ freq }}</span>
		<i class="booth-air" :class="{lit: playing}">
			<b class="air-dot" aria-hidden="true"></b>
			<span>{{ statusText }}</span>
			<span v-if="playing" class="eq-bars" aria-hidden="true"><em></em><em></em><em></em><em></em></span>
		</i>
	</div>
	<div class="booth-bottom">
		<span class="booth-callsign">{{ displayCallsign }}</span>
		<strong>Nori 直播间</strong>
		<p v-if="subtitle" class="booth-sub">{{ subtitle }}</p>
	</div>
</div>
</template>

<style scoped>
.booth {
	height: clamp(148px, 29dvh, 270px);
	box-sizing: border-box;
	position: relative;
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	padding: 12px max(16px, calc((100% - 580px) / 2)) 14px;
	color: #fff;
	text-shadow: 0 1px 6px rgba(0, 0, 0, 0.85);
	background:
		linear-gradient(180deg, rgba(5, 8, 17, 0.55) 0%, transparent 34%),
		linear-gradient(0deg, rgba(10, 19, 38, 0.88) 0%, rgba(10, 19, 38, 0.25) 45%, transparent 72%);
	pointer-events: none;
}
.booth-top {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
}
.booth-tag,
.booth-callsign {
	font: 600 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
	letter-spacing: 0.1em;
	color: rgba(230, 241, 247, 0.86);
}
.booth-air {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	font: 700 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	font-style: normal;
	padding: 5px 9px;
	border-radius: var(--ui-radius-pill);
	background: rgba(13, 27, 51, 0.78);
	border: 1px solid rgba(127, 212, 230, 0.35);
	color: #a9f1c8;
}
.booth-air.lit {
	background: rgba(6, 44, 61, 0.9);
	border-color: var(--px-cyan);
	color: #d6fbff;
}
.air-dot {
	width: 7px;
	height: 7px;
	border-radius: 999px;
	background: #4aa87a;
}
.booth-air.lit .air-dot {
	background: #ff6b6b;
	animation: booth-pulse 1.1s ease-in-out infinite;
}
.eq-bars {
	display: inline-flex;
	align-items: flex-end;
	gap: 2px;
	height: 11px;
}
.eq-bars em {
	display: block;
	width: 2px;
	height: 4px;
	background: var(--px-hilite);
	animation: booth-eq 0.9s ease-in-out infinite;
}
.eq-bars em:nth-child(2) { animation-delay: 0.15s; }
.eq-bars em:nth-child(3) { animation-delay: 0.32s; }
.eq-bars em:nth-child(4) { animation-delay: 0.48s; }
.booth-bottom strong {
	display: block;
	font-size: 21px;
	line-height: 1.2;
	margin-top: 2px;
}
.booth-sub {
	margin: 3px 0 0;
	font-size: 12px;
	color: rgba(230, 241, 247, 0.82);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
@keyframes booth-pulse {
	0%, 100% { opacity: 1; }
	50% { opacity: 0.35; }
}
@keyframes booth-eq {
	0%, 100% { height: 3px; }
	50% { height: 11px; }
}
@media (orientation: landscape) {
	.booth { height: clamp(112px, 30dvh, 240px); }
}
@media (prefers-reduced-motion: reduce) {
	.booth-air.lit .air-dot,
	.eq-bars em { animation: none; }
}
</style>

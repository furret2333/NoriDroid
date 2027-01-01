<script setup lang="ts">
import {computed} from "vue"
import {formatMeta, type Format} from "../services/radio/program"

const props = defineProps<{
	radioActive: boolean
	radioBuffering: boolean
	radioJob: string
	radioFormat: Format
	radioTitle: string
	pomoPhase: string
	pomoPaused: boolean
	pomoTime: string
	memOrganizing: boolean
}>()

const emit = defineEmits<{
	open: [panel: "radio" | "pomo" | "memories"]
	pauseRadio: []
}>()

const showRadioLive = computed(() => props.radioActive)
const showRadioJob = computed(() => !props.radioActive && !!props.radioJob)
const showPomo = computed(() => props.pomoPhase !== "idle")
const showMem = computed(() => props.memOrganizing)
const anyVisible = computed(() => showRadioLive.value || showRadioJob.value || showPomo.value || showMem.value)
const freq = computed(() => formatMeta[props.radioFormat]?.freq ?? "98.4")
const pomoLabel = computed(() => {
	const prefix = props.pomoPhase === "break" ? "休息" : props.pomoPaused ? "已暂停" : "专注"
	return `${prefix} ${props.pomoTime}`
})
</script>

<template>
	<div v-if="anyVisible" class="live-pills" aria-label="后台活动状态">
		<div v-if="showRadioLive" class="live-pill radio" :title="radioTitle || 'Nori 电台'">
			<button type="button" class="pill-main" @click="emit('open', 'radio')">
				<span class="pill-eq" :class="{buffering: radioBuffering}" aria-hidden="true"><i></i><i></i><i></i></span>
				<span>FM {{ freq }}</span>
			</button>
			<button type="button" class="pill-stop" aria-label="暂停电台" title="暂停电台" @click.stop="emit('pauseRadio')">Ⅱ</button>
		</div>

		<button v-else-if="showRadioJob" type="button" class="live-pill job" @click="emit('open', 'radio')">
			<span class="pill-dot" aria-hidden="true"></span>
			<span>电台制作中</span>
		</button>

		<button v-if="showPomo" type="button" class="live-pill pomo" :class="{rest: pomoPhase === 'break', paused: pomoPaused}" @click="emit('open', 'pomo')">
			<span class="pill-dot" aria-hidden="true"></span>
			<span>{{ pomoLabel }}</span>
		</button>

		<button v-if="showMem" type="button" class="live-pill mem" @click="emit('open', 'memories')">
			<span class="pill-dot" aria-hidden="true"></span>
			<span>整理记忆</span>
		</button>
	</div>
</template>

<style scoped lang="less">
.live-pills {
	display: flex;
	align-items: center;
	gap: 6px;
	flex-wrap: wrap;
	justify-content: flex-end;
	pointer-events: auto;
	max-width: 62vw;
}
.live-pill {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	min-height: 30px;
	padding: 4px 10px;
	border-radius: var(--ui-radius-pill);
	background: rgba(10, 19, 38, 0.72);
	border: 1px solid var(--ui-line-c);
	color: var(--fg);
	font: 600 11px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
	cursor: pointer;
	box-shadow: var(--ui-shadow);
	backdrop-filter: blur(var(--ui-blur-chip));
	&.radio {
		padding: 0;
		overflow: hidden;
		border-color: color-mix(in srgb, var(--px-cyan) 65%, transparent);
	}
	&.pomo {
		border-color: color-mix(in srgb, var(--px-amber) 55%, transparent);
		.pill-dot { background: var(--px-amber); }
		&.rest {
			border-color: color-mix(in srgb, var(--px-green) 55%, transparent);
			.pill-dot { background: var(--px-green); }
		}
		&.paused .pill-dot { animation: none; opacity: 0.55; }
	}
	&.mem .pill-dot { background: var(--px-violet); }
}
.pill-main,
.pill-stop {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	min-height: 30px;
	border: 0;
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.pill-main { padding: 4px 8px 4px 10px; color: var(--px-hilite); }
.pill-stop {
	padding: 4px 9px;
	border-left: 1px solid var(--ui-line-c-soft);
	color: var(--fg-2);
	&:active { background: rgba(127, 212, 230, 0.14); }
}
.pill-dot {
	width: 6px;
	height: 6px;
	border-radius: 50%;
	background: var(--px-cyan);
	animation: pill-pulse 1.3s ease-in-out infinite;
}
.pill-eq {
	display: inline-flex;
	align-items: flex-end;
	gap: 2px;
	height: 10px;
	i {
		display: block;
		width: 2px;
		height: 4px;
		background: var(--px-cyan);
		animation: pill-eq 0.9s ease-in-out infinite;
		&:nth-child(2) { animation-delay: 0.18s; }
		&:nth-child(3) { animation-delay: 0.36s; }
	}
	&.buffering i { animation: none; height: 4px; opacity: 0.55; }
}
@keyframes pill-pulse {
	0%, 100% { opacity: 1; }
	50% { opacity: 0.35; }
}
@keyframes pill-eq {
	0%, 100% { height: 3px; }
	50% { height: 10px; }
}
@media (prefers-reduced-motion: reduce) {
	.pill-dot,
	.pill-eq i { animation: none; }
}
</style>

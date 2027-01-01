<template>
	<dialog ref="dialog" class="study-room" aria-label="深海自习室" :data-lamp="lamp"
		@cancel.prevent="back" @pointerdown.stop @pointermove.stop @click.stop @touchstart.stop @touchmove.stop @touchend.stop>
		<div class="ocean" :class="{missing: noPicture}" :style="scene ? {'--study-image': 'url(' + scene + ')'} : undefined" @click.self="toggleChrome">
			<div v-if="!noPicture" class="scene" @click.self="toggleChrome">
				<div class="art">
					<img :src="scene || roomPhoto" alt="海底观景窗前，左边是台灯和桌钟，右边摊着一本海洋图鉴。" draggable="false" @error="fallbackScene">
					<svg v-if="!scene" class="shoal" viewBox="0 0 150 56" aria-hidden="true">
						<path d="M4 22 21 30Q48 10 80 29Q54 48 21 33L4 43Q11 32 4 22M66 4 78 8Q96 -2 117 9Q100 21 78 11L66 17Q71 10 66 4M94 39 105 42Q121 34 147 45Q126 54 105 45L94 51Z"/>
					</svg>
					<img v-if="reader && failedReader !== reader" :key="reader" v-show="!visible" class="reader" :src="reader"
						alt="Nori 在右侧低头看图鉴。" draggable="false" @error="failedReader = reader">
					<button v-if="readerCanvas" ref="seat" class="reader seat" :class="{visible, classic: modelId === 'Nori'}"
						:disabled="!visible" aria-label="轻点正在读书的 Nori" @click="respond($event) || toggleChrome()"></button>
				</div>
				<button class="object clock" :aria-label="clockLabel" @click="open('clock')">
					<span class="digits" :class="{masked: hideDigits, long: digits.length > 5}">{{ digits }}</span>
				</button>
				<button class="object lamp" aria-label="调整桌边台灯" @click="open('lamp')"></button>
				<button class="object ribbon" aria-label="翻开书签" @click="open('note')"><span></span></button>
			</div>
			<button v-else class="fallback-clock" :aria-label="clockLabel" @click="open('clock')">{{ digits }}</button>
		</div>
		<header :class="{quiet: !chrome}">
			<div class="title">
				<svg viewBox="0 0 30 24" aria-hidden="true"><path d="M2 9q6 6 13 0t13 0M2 16q6 6 13 0t13 0"/><circle cx="18" cy="3" r="2" stroke="none" fill="#ffc578"/></svg>
				<h1>深海自习室</h1>
			</div>
			<button class="leave" @click="exit('leave')">
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4v16h6M9 12h12m-5-5 5 5-5 5"/></svg>离开
			</button>
		</header>
		<nav aria-label="桌面物件" :class="{quiet: !chrome}">
			<span class="phase" role="status">{{ phaseText }}</span>
			<button :aria-expanded="sheet === 'clock'" @click="open('clock')">
				<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>桌钟
			</button>
			<button :aria-expanded="sheet === 'note'" @click="open('note')">
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5z"/></svg>书签
			</button>
			<button :aria-expanded="sheet === 'lamp'" @click="open('lamp')">
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13L8 4h8l4 9zM12 13v7m-5 0h10m0-7v3"/></svg>台灯
			</button>
		</nav>
		<div v-if="sheet" class="veil" @click.self="back">
			<section ref="sheetBody" class="controls" role="dialog" aria-modal="true" aria-labelledby="study-heading" tabindex="-1" @keydown.tab="containFocus">
				<div class="bar">
					<h2 id="study-heading">{{ heading }}</h2>
					<button class="close" @click="back">{{ confirming ? '返回' : '收起' }}</button>
				</div>
				<template v-if="sheet === 'clock'">
					<template v-if="!model.studyReady">
						<p>暂时无法确认计时状态，可以先坐一会儿。</p>
						<button class="primary" @click="refreshTime">重新读取</button>
					</template>
					<template v-else-if="!running">
						<p>只计这一段，到点后停下。</p>
						<button class="primary" @click="control('start')">陪我五分钟</button>
					</template>
					<template v-else-if="!ours">
						<p>{{ timer.rebootPending ? '需要先确认重启前的时间。' : '已有计时，离开房间不会结束这一段。' }}</p>
						<button class="primary" @click="exit('panel')">打开专注面板</button>
					</template>
					<template v-else-if="stopping">
						<p>只记录实际投入的时间。</p>
						<div class="buttons">
							<button @click="back">取消</button>
							<button class="primary" @click="control('stop')">确认结束并保存</button>
						</div>
					</template>
					<template v-else>
						<div class="buttons">
							<button @click="hideDigits = !hideDigits">{{ hideDigits ? '显示数字' : '隐藏数字' }}</button>
							<button class="soft" @click="control(timer.paused ? 'resume' : 'pause')">{{ timer.paused ? '继续' : '暂停' }}</button>
							<button class="primary" @click="stopping = snapshot()">结束并保存</button>
						</div>
					</template>
				</template>
				<template v-else-if="sheet === 'lamp'">
					<div class="buttons">
						<button v-for="item in lights" :key="item.value" :aria-pressed="lamp === item.value" @click="changeLamp(item.value)">
							<i :style="{background: item.color}"></i>{{ item.name }}
						</button>
					</div>
					<p v-if="lightError" role="status">本次灯色已生效，暂时无法保存偏好。</p>
				</template>
				<template v-else-if="confirm === 'discard'">
					<p>书签里的修改还没有保存。</p>
					<div class="buttons">
						<button @click="back">继续编辑</button>
						<button class="primary" @click="emitExit">放弃草稿并离开</button>
					</div>
				</template>
				<template v-else>
					<p v-if="error" role="alert">{{ error }}</p>
					<template v-if="unreadable">
						<p v-if="dirty">这次输入的草稿还在。</p>
						<button class="soft" @click="refresh">重新读取</button>
					</template>
					<template v-else-if="changed">
						<p role="alert">另一窗口已修改书签。你的草稿还在。</p>
						<p class="latest">最新留言　{{ base?.note ?? '已清除' }}</p>
						<div class="buttons">
							<button @click="resolveConflict(true)">改用最新留言</button>
							<button class="soft" @click="resolveConflict(false)">继续编辑我的草稿</button>
						</div>
					</template>
					<p v-else-if="confirm === 'replace' || confirm === 'remove'" class="latest">原留言　{{ base?.note }}</p>
					<p v-else>{{ base?.meta?.status === 'ended' ? '上次的约定已结束。' : base?.note ? '与主聊天和悬浮聊天共用这条留言。' : '还没有留言。下次点开书签就能看到。' }}</p>
					<template v-if="ready && base?.note && !dirty && !confirm">
						<small v-if="base.meta">你发起 · 第 {{ base.meta.revision }} 版 · {{ base.meta.status === 'shelved' ? '已搁置' : new Date(base.meta.eligible).toLocaleDateString() + ' 起可提' }}</small>
						<p v-if="invitation && !running" ref="invitationEl">{{ invitation }}</p>
						<div class="buttons">
							<button @click="setStatus(base.meta?.status === 'shelved' ? 'active' : 'shelved')">{{ base.meta?.status === 'shelved' ? '恢复约定' : '先搁置' }}</button>
							<button @click="setStatus('ended')">已完成</button>
						</div>
					</template>
					<textarea v-if="!unreadable || dirty" v-model="draft" aria-label="接续留言" maxlength="500" rows="3" :readonly="confirm !== ''"
						placeholder="下次补左眼的高光" spellcheck="false" @keydown.stop.exact.enter></textarea>
					<div v-if="confirm" class="buttons">
						<button @click="back">取消</button>
						<button class="primary" @click="storeNote(confirm === 'remove')">{{ confirm === 'remove' ? '确认清除' : '确认替换' }}</button>
					</div>
					<div v-else-if="ready" class="buttons">
						<button v-if="base?.note && !dirty" @click="storeNote(true)">清除留言</button>
						<button v-if="dirty" @click="resolveConflict(true)">撤销编辑</button>
						<button class="primary" :disabled="!canSave" @click="storeNote(false)">保存书签</button>
					</div>
				</template>
			</section>
		</div>
		<p v-if="feedback" class="notice" role="status">{{ feedback }}</p>
	</dialog>
</template>

<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch, toRef} from "vue"
import roomPhoto from "../assets/study-room.jpg"
import {studyScene} from "../services/resources"
import argReader from "../assets/study-arg.webp"
import classicReader from "../assets/study-classic.webp"
import {useStudyReader} from "../composables/useStudyReader"
import {useStudyBookmark} from "../composables/useStudyBookmark"
import {markContinuationShown} from "../services/chat/continuation"

type TimerIdentity = {sessionId?: string; revision?: number}
type TimerAction = "start" | "pause" | "resume" | "stop"
type Sheet = "clock" | "note" | "lamp"
type Destination = "leave" | "panel"
type StudyModel = {
	pomo: TimerIdentity & {phase: string; paused: boolean; rebootPending?: boolean; study?: boolean}
	pomoFmt: string
	studyMessage: string
	studyReady: boolean
	studyAction: (kind: TimerAction | "refresh", expected?: TimerIdentity) => void
}
const props = defineProps<{model: StudyModel; modelId: string; readerCanvas: HTMLCanvasElement | null}>()
// 首次体验用预渲染的 ARGNori 插画。自定义模型没有对应读书图时保留空座。
const reader = computed(() => {
	if (!props.modelId || props.modelId === "ARGNori") return argReader
	if (props.modelId === "Nori") return classicReader
	return undefined
})
const failedReader = ref<string>()
const emit = defineEmits<{leave: []; panel: []; reading: [active: boolean]}>()
const {seat, visible, respond} = useStudyReader(toRef(props, "readerCanvas"), toRef(props, "modelId"), active => emit("reading", active))
const dialog = ref<HTMLDialogElement>()
const sheetBody = ref<HTMLElement>()
const sheet = ref<Sheet>()
const chrome = ref(true)
const noPicture = ref(false)
const scene = ref(studyScene())
function fallbackScene() {
	if (scene.value) scene.value = undefined
	else noPicture.value = true
}
const {base, draft, error, changed, unreadable, confirm, dirty, ready, canSave, refresh, resolveConflict, save, invitation, setStatus} = useStudyBookmark()
const invitationEl = ref<HTMLElement>()
watch(invitationEl, (element, _, cleanup) => {
	const state = base.value
	if (!element || !state || !("IntersectionObserver" in window)) return
	const observer = new IntersectionObserver(([entry]) => {
		if (!entry?.isIntersecting || entry.intersectionRatio < 0.6 || document.hidden || window.__noriAppPaused || !element.isConnected || base.value?.raw !== state.raw) return
		markContinuationShown(state)
		observer.disconnect()
	}, {threshold: 0.6})
	observer.observe(element)
	cleanup(() => observer.disconnect())
}, {flush: "post"})
const feedback = ref("")
let toast: number | undefined
let opener: HTMLElement | null = null
let destination: Destination = "leave"

function flash(message: string) {
	window.clearTimeout(toast)
	feedback.value = message
	toast = window.setTimeout(() => feedback.value = "", 4600)
}
watch(() => props.model.studyMessage, flash)

const timer = computed(() => props.model.pomo)
const running = computed(() => timer.value.phase !== "idle")
const ours = computed(() => running.value && timer.value.study && !timer.value.rebootPending)
const phaseText = computed(() => {
	if (!props.model.studyReady) return "待确认"
	if (!running.value) return "未计时"
	if (timer.value.paused) return "已暂停"
	return timer.value.phase === "break" ? "休息中" : timer.value.phase === "countUp" ? "正计时" : "计时中"
})
const hideDigits = ref(false)
const localTime = ref("")
const digits = computed(() => {
	if (!props.model.studyReady || !running.value) return localTime.value
	if (hideDigits.value) return timer.value.paused ? "暂停" : "专注"
	return props.model.pomoFmt
})
const clockLabel = computed(() => "桌上的钟，" + phaseText.value + "，" + digits.value)
const stopping = ref<TimerIdentity>()
const confirming = computed(() => stopping.value || confirm.value)
const heading = computed(() => {
	if (sheet.value === "lamp") return "台灯"
	if (sheet.value === "clock") return stopping.value ? "结束这一段？" : ours.value ? "本次五分钟" : "桌钟"
	if (confirm.value === "discard") return "离开房间？"
	if (confirm.value === "replace") return "替换原留言？"
	return confirm.value === "remove" ? "清除这条留言？" : "给下次留一句"
})
function snapshot(): TimerIdentity {
	const {sessionId, revision} = timer.value
	return {sessionId, revision}
}
let displayed: TimerIdentity
function refreshTime() {
	props.model.studyAction("refresh")
	displayed = snapshot()
}
function control(kind: TimerAction) {
	const expected = stopping.value ?? displayed
	stopping.value = undefined
	props.model.studyAction(kind, expected)
	displayed = snapshot()
	if (kind === "stop" && !running.value) fold()
	else if (kind === "start" && ours.value) fold()
}
watch(() => timer.value.sessionId, () => {
	hideDigits.value = false
	if (!running.value && stopping.value) stopping.value = undefined
})
watch(() => [timer.value.sessionId, timer.value.revision], () => {
	// 只在新状态已绘制后更新操作依据。结束确认始终使用初次点按时的会话。
	if (sheet.value === "clock" && !stopping.value) displayed = snapshot()
}, {flush: "post"})

const lights = [
	{value: "sea", name: "海蓝", color: "#7bc9e6"},
	{value: "paper", name: "阅读", color: "#fff9e7"},
	{value: "warm", name: "暖黄", color: "#ffbe65"},
]
const lampKey = "nori.study.lamp.v1"
const lamp = ref("paper")
const lightError = ref(false)
function changeLamp(value: string) {
	lamp.value = value
	try {
		localStorage.setItem(lampKey, value)
		lightError.value = false
	} catch { lightError.value = true }
}
function storeNote(remove: boolean) {
	if (!save(remove)) return
	fold()
	flash(remove ? "书签已清除" : "书签已保存")
}
function open(name: Sheet) {
	opener = document.activeElement as HTMLElement | null
	chrome.value = true
	feedback.value = ""
	if (name === "note") refresh()
	if (name === "clock") refreshTime()
	sheet.value = name
	nextTick(() => sheetBody.value?.focus())
}
function fold() {
	sheet.value = undefined
	stopping.value = undefined
	confirm.value = ""
	nextTick(() => opener?.focus({preventScroll: true}))
}
function emitExit() {
	if (destination === "panel") emit("panel")
	else emit("leave")
}
function exit(target: Destination) {
	destination = target
	if (!dirty.value) return emitExit()
	open("note")
	confirm.value = "discard"
}
function back() {
	if (confirm.value || stopping.value) {
		confirm.value = ""
		stopping.value = undefined
		displayed = snapshot()
	} else if (sheet.value) fold()
	else if (!chrome.value) chrome.value = true
	else exit("leave")
}
function toggleChrome() {
	if (!sheet.value) chrome.value = !chrome.value
}
function containFocus(event: KeyboardEvent) {
	const fields = sheetBody.value?.querySelectorAll<HTMLElement>("button:not(:disabled), textarea")
	if (!fields?.length) return
	const first = fields[0], last = fields[fields.length - 1]
	if (event.shiftKey ? document.activeElement === first || document.activeElement === sheetBody.value : document.activeElement === last) {
		event.preventDefault()
		;(event.shiftKey ? last : first).focus()
	}
}

let wallClock: number | undefined
function updateClock() {
	window.clearTimeout(wallClock)
	if (document.hidden) return
	const date = new Date()
	localTime.value = String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0")
	wallClock = window.setTimeout(updateClock, 60000 - (date.getTime() % 60000))
}
onMounted(() => {
	try {
		const last = localStorage.getItem(lampKey)
		if (last && lights.some(item => item.value === last)) lamp.value = last
	} catch { lightError.value = true }
	if (dialog.value?.showModal) dialog.value.showModal()
	else dialog.value?.setAttribute("open", "")
	updateClock()
	refreshTime()
	document.addEventListener("visibilitychange", updateClock)
})
onBeforeUnmount(() => {
	document.removeEventListener("visibilitychange", updateClock)
	window.clearTimeout(wallClock)
	window.clearTimeout(toast)
	dialog.value?.close?.()
})
defineExpose({back})
</script>

<style scoped src="./studyRoom.css"></style>

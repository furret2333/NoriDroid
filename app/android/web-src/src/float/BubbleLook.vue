<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref} from "vue"
import {loadSettings} from "../services/chat"
import {readSilence} from "../services/chat/replyStyle"
import {bubbleLookLimit, inspect, type LookBridge, type LookExchange} from "../services/look"
import {serviceEndpoint} from "../services/serviceEndpoint"
import BubbleLookPreview from "./BubbleLookPreview.vue"

const props = defineProps<{mode: "once" | "live"; bridge: LookBridge}>()
const emit = defineEmits<{close: []; respond: [answer: string]}>()
const bridge = props.bridge
const live = ref(props.mode === "live")
const state = ref<"idle" | "asking" | "capturing" | "preview" | "sending" | "chat" | "done">("idle")
const preview = ref<InstanceType<typeof BubbleLookPreview>>()
const image = ref("")
const question = ref("")
const answer = ref("")
const notice = ref("")
const requests = ref(0)
const turns: LookExchange[] = []
const {baseUrl, apiKey, model} = loadSettings()
const settings = {baseUrl, apiKey, model}
const endpoint = serviceEndpoint(settings.baseUrl)
const provider = endpoint ? new URL(endpoint).hostname : ""
let lease = ""
let request: AbortController | undefined
let timer: ReturnType<typeof setInterval> | undefined
let deadline = 0

function foreground() {
	return !document.hidden && !window.__noriAppPaused
}
function valid() {
	return foreground() && !readSilence() && !!lease && bridge.status() === "active" && bridge.version() === lease
}
function stop(message = "", keepAnswer = false) {
	clearInterval(timer)
	request?.abort()
	request = undefined
	bridge.stop()
	lease = image.value = question.value = ""
	turns.length = 0
	if (!keepAnswer) answer.value = ""
	state.value = keepAnswer ? "done" : "idle"
	notice.value = message
}
function pause() {
	// The system consent activity pauses us before returning a grant.
	if (state.value === "asking") return
	stop()
	emit("close")
}
function visibility() {
	if (document.hidden) pause()
}
function capture() {
	if (!valid()) return stop("共享已结束")
	if (state.value !== "asking" && state.value !== "chat") return
	notice.value = ""
	state.value = "capturing"
	deadline = Date.now() + 8000
	bridge.sample()
}
function poll() {
	if (!foreground()) return
	// While chatting the virtual display has no reader. Only check the grant.
	if (state.value !== "asking" && state.value !== "capturing" && valid()) return
	const result = JSON.parse(bridge.take())
	if (result.error) return stop(result.error)
	if (state.value === "asking" && bridge.status() === "asking") {
		if (Date.now() > deadline) stop("系统未完成授权，请重试")
		return
	}
	if (!valid()) return stop("共享已结束")
	if (state.value === "asking") return capture()
	if (state.value !== "capturing") return
	if (Date.now() > deadline) return stop("没有收到画面，请重试")
	if (!result.image) return
	if (result.lease !== lease || !result.image.startsWith("data:image/")) return stop("请重新确认共享范围")
	image.value = result.image
	state.value = "preview"
}
function openPicker() {
	emit("close")
	const host = window as Window & {NoriChat?: {openMainPanel?(target: string): void}}
	host.NoriChat?.openMainPanel?.("look")
}
function start() {
	if (state.value !== "idle" && state.value !== "done") return
	if (!bridge.supported()) return stop("悬浮截屏需要 Android 14 或更高版本，可在主窗口选图。")
	if (!provider || !settings.apiKey.trim() || !settings.model.trim()) return stop("请先在设置里配置支持图片的模型")
	if (readSilence()) return stop("请先退出安静模式")
	requests.value = 0
	answer.value = notice.value = ""
	state.value = "asking"
	deadline = Date.now() + 120000
	bridge.start()
	lease = bridge.version()
	timer = setInterval(poll, 250)
}
async function send() {
	const withImage = state.value === "preview"
	const text = live.value ? question.value.trim() : ""
	if (!withImage && (state.value !== "chat" || !text)) return
	if (request || requests.value >= bubbleLookLimit || !valid()) return
	const jpeg = withImage ? preview.value?.jpeg() : ""
	if (withImage && !jpeg) return
	const current = new AbortController()
	request = current
	state.value = "sending"
	image.value = notice.value = ""
	requests.value++
	try {
		const reply = await inspect(settings, text, jpeg || "", current.signal, valid, lease, turns)
		if (current.signal.aborted || !valid()) return
		question.value = ""
		answer.value = reply
		emit("respond", reply)
		if (!live.value || requests.value >= bubbleLookLimit) return stop("共享已结束", true)
		turns.push({question: text, answer: reply})
		if (turns.length > 2) turns.shift()
		state.value = "chat"
	} catch {
		if (!current.signal.aborted) stop("没收到回复，请检查网络和模型的图片支持。")
	} finally {
		if (request === current) request = undefined
	}
}
onMounted(() => {
	bridge.previewVisible?.(true)
	document.addEventListener("visibilitychange", visibility)
	window.addEventListener("nori-app-pause", pause)
	start()
})
onBeforeUnmount(() => {
	document.removeEventListener("visibilitychange", visibility)
	window.removeEventListener("nori-app-pause", pause)
	stop()
	bridge.previewVisible?.(false)
})
</script>

<template>
	<section class="bubble-look" aria-label="给 Nori 看">
		<div class="row">
			<strong>{{ live ? "陪我看" : "给 Nori 看" }}</strong>
			<span v-if="state !== 'idle' && state !== 'done' && state !== 'asking'" class="sharing">共享中{{ live ? ' · ' + requests + '/' + bubbleLookLimit : '' }}</span>
			<button class="leave" @click="emit('close')">{{ state === "idle" || state === "done" ? "回聊天" : "结束" }}</button>
		</div>
		<div v-if="state === 'preview'" class="preview">
			<BubbleLookPreview ref="preview" :image="image" @failed="stop('无法读取画面，请重新截取')" />
			<small>仅发送预览给 {{ provider }}，留意通知等隐私</small>
		</div>
		<div v-else class="response" role="status">
			<span v-if="state === 'asking'">请授权共享整个屏幕，确认预览后才会发送。</span>
			<span v-else-if="state === 'capturing'">正在截取当前画面…</span>
			<span v-else-if="state === 'sending'">Nori 正在想…</span>
			<template v-else>{{ answer }}<small v-if="notice">{{ notice }}</small></template>
		</div>
		<template v-if="state === 'preview' || state === 'chat'">
			<input v-if="live" v-model="question" maxlength="240" autocomplete="off" aria-label="视觉追问"
				:placeholder="state === 'chat' ? '接着聊，或看一张新画面' : '想问什么？留空也可以'" />
			<div v-if="state === 'preview'" class="row">
				<button v-if="!requests" :aria-pressed="live" @click="live = !live">{{ live ? '改为单次' : '陪我看' }}</button>
				<button v-else @click="image = ''; state = 'chat'">取消这张</button>
				<button class="primary" @click="send">发给 Nori</button>
			</div>
			<div v-else class="row">
				<button @click="capture">看新画面</button>
				<button class="primary" :disabled="!question.trim()" @click="send">只发文字</button>
			</div>
		</template>
		<button v-else-if="state === 'idle' && bridge.supported()" @click="start">重新授权截屏</button>
		<button v-else-if="!bridge.supported()" @click="openPicker">去主窗口选图</button>
	</section>
</template>

<style scoped>
.bubble-look { display:flex; flex-direction:column; flex:1; min-height:0; overflow:auto; gap:7px; padding:0 10px 10px; color:#ebf3ff; font-size:14px; }
.row { display:flex; align-items:center; gap:6px; }
.leave { margin-left:auto; }
.sharing { color:#8df2d9; font-size:12px; }
.response { flex:1; min-height:48px; white-space:pre-wrap; overflow-wrap:anywhere; overflow:auto; line-height:1.6; }
.preview { display:flex; flex-direction:column; gap:5px; flex:1; min-height:166px; }
small { display:block; color:#b8cde5; font-size:11px; overflow-wrap:anywhere; }
input, .bubble-look :deep(button) { padding:6px 9px; background:#293c56; border:none; border-radius:10px; color:inherit; font-size:13px; min-height:34px; box-sizing:border-box; }
input { width:100%; }
input::placeholder { color:#b8cde5; }
.bubble-look .primary { flex:1; color:#0f2832; background:#91eedb; font-weight:bold; }
button:disabled { opacity:.5; }
</style>

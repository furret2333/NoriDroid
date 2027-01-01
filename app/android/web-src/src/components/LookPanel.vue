<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref} from "vue"
import {pickImageFile} from "../services/chat"
import {serviceEndpoint} from "../services/serviceEndpoint"
import {readSelection, localDetector, difference, drawSelection, inspect, sketch, whole, type Area, type LookBridge, type VisionConfig} from "../services/look"
const props = defineProps<{settings: VisionConfig; busy: boolean}>()
const emit = defineEmits<{glance: [point?: {x: number; y: number}]}>()
const host = window as Window & {NoriLook?: LookBridge; __noriLookBack?: () => boolean}
const bridge = host.NoriLook
const dialog = ref<HTMLDialogElement>()
const preview = ref<HTMLCanvasElement>()
const source = ref<HTMLImageElement>()
const opened = ref(false)
const image = ref("")
const lease = ref("")
const frame = ref("")
const confirmed = ref(false)
const status = ref("idle")
const tool = ref<"crop" | "mask">("crop")
const question = ref("")
const textOnly = ref(false)
const message = ref("")
const answer = ref("")
const sending = ref(false)
const tracking = ref(false)
const interval = ref(10)
const mode = ref("光影")
const selection = ref<Area>()
const marker = ref<Area>()
const ready = ref(false)
const detecting = ref(false)
const canRead = !!localDetector()
let hideMarker: ReturnType<typeof setTimeout> | undefined
const provider = computed(() => {
	const endpoint = serviceEndpoint(props.settings.baseUrl)
	return endpoint ? new URL(endpoint).hostname : ""
})
let start: {x: number; y: number} | undefined
let crop = whole(), masks: Area[] = []
let request: AbortController | undefined
let timer: ReturnType<typeof setInterval> | undefined
let sequence = 0, sampled = 0, until = 0
let baseline: Uint8Array | undefined
let previousShape = ""
const clearRequest = () => { request?.abort(); request = undefined; sending.value = false; answer.value = "" }
function endTracking() { tracking.value = false; baseline = undefined; until = 0 }
function cancelSelection() { start = undefined; selection.value = undefined }
function clearMarker() {
	clearTimeout(hideMarker)
	bridge?.hideSelection?.()
	if (marker.value) emit("glance")
	marker.value = undefined
}
function invalidate() {
	sequence++
	ready.value = false
	detecting.value = false
	clearMarker()
	cancelSelection()
	if (preview.value) preview.value.width = 0
}
function discard() {
	invalidate()
	clearRequest()
	endTracking()
	lease.value = ""
	frame.value = ""
	confirmed.value = false
	question.value = ""
	textOnly.value = false
	crop = whole()
	masks = []
	image.value = ""
}
function stop() {
	bridge?.stop()
	discard()
	status.value = "idle"
	message.value = "已停止。已发送的内容由接收服务处理。"
}
function close() {
	clearInterval(timer)
	stop()
	opened.value = false
	question.value = message.value = ""
	textOnly.value = false
	dialog.value?.close()
	bridge?.previewVisible?.(false)
}
function back() { if (!opened.value) return false; close(); return true }
function updatePreview() {
	if (!preview.value || !source.value?.naturalWidth || !source.value.complete || source.value.currentSrc !== image.value) return
	drawSelection(source.value, crop, masks, preview.value)
	ready.value = true
	if (tracking.value && baseline) {
		const next = sketch(preview.value)
		const percent = difference(baseline, next)
		message.value = "与起始选区相比，约 " + percent + "% 的采样点明显变化。分析前请再次确认。"
	}
}
function display(url: string, version = "") {
	if (!url.startsWith("data:image/")) return
	if (!version || lease.value !== version) discard()
	else {
		if (image.value === url && ready.value) { updatePreview(); return }
		invalidate()
		clearRequest()
	}
	lease.value = version
	image.value = url
	// Selecting the same image twice may leave the DOM src unchanged and skip the load event.
	void nextTick(() => { if (!ready.value && image.value === url) updatePreview() })
}
async function pick() {
	stop()
	const ticket = sequence
	const result = await pickImageFile()
	if (!opened.value || ticket !== sequence) return
	message.value = result.message || ""
	if (result.ok && result.dataUrl) display(result.dataUrl)
}
function pos(e: PointerEvent) {
	const box = source.value!.getBoundingClientRect()
	const clamp = (n: number) => Math.min(1, Math.max(0, n))
	return {x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height)}
}
function begin(e: PointerEvent) {
	if (tracking.value || !ready.value) return
	clearMarker()
	start = pos(e)
	source.value!.setPointerCapture(e.pointerId)
}
function move(e: PointerEvent) {
	if (!start) return
	const point = pos(e)
	selection.value = {x: Math.min(start.x, point.x), y: Math.min(start.y, point.y),
		width: Math.abs(start.x-point.x), height: Math.abs(start.y-point.y)}
}
function finish(e: PointerEvent) {
	if (!start) return
	move(e)
	const rect = selection.value
	cancelSelection()
	if (!rect || rect.width < .01 || rect.height < .01) return
	invalidate()
	clearRequest()
	marker.value = rect
	const box = source.value!.getBoundingClientRect()
	if (tool.value === "crop") emit("glance", {
		x: box.left + box.width * (rect.x + rect.width / 2),
		y: box.top + box.height * (rect.y + rect.height / 2),
	})
	if (tool.value === "crop" && confirmed.value && frame.value && lease.value && valid()) {
		bridge?.point?.(lease.value, frame.value, rect.x, rect.y, rect.width, rect.height)
	}
	hideMarker = setTimeout(clearMarker, 4000)
	if (tool.value === "mask") masks.push(rect)
	else crop = rect
	updatePreview()
}
function reset() {
	invalidate()
	clearRequest()
	crop = whole()
	masks = []
	updatePreview()
}
function valid() {
	return opened.value && !document.hidden && !window.__noriAppPaused &&
		(!lease.value || (bridge?.status() === "active" && lease.value === bridge.version()))
}
async function detect() {
	if (!valid() || !preview.value || !ready.value || detecting.value) return
	if (question.value.trim() && !confirm("将用识别文字替换当前问题，继续吗？")) return
	const ticket = sequence
	endTracking()
	clearRequest()
	detecting.value = true
	try {
		const text = await readSelection(preview.value)
		if (ticket !== sequence || !valid()) return
		if (!text) { message.value = "选区内未识别出文字"; return }
		question.value = text
		textOnly.value = true
		message.value = "请核对识别文字，可修改。确认后只会发送这些文字。"
	} catch { if (ticket === sequence) message.value = "本机识别不可用，可改为粘贴文字" }
	finally { if (ticket === sequence) detecting.value = false }
}
function endOnRequest(value = question.value) {
	endTracking()
	if (/^(?:请)?(?:先让我自己画|停止观察|别看了|不用看了)[吧了。！!]*$/.test(value.trim())) stop()
}
async function submit() {
	endOnRequest()
	if (!valid() || !provider.value || props.busy || sending.value || detecting.value || start ||
		(textOnly.value ? !question.value.trim() : !ready.value || !preview.value?.width)) return
	const content = textOnly.value ? "" : preview.value!.toDataURL("image/jpeg", .9)
	const {baseUrl, apiKey, model} = props.settings
	const settings = {baseUrl, apiKey, model}
	const controller = request = new AbortController()
	message.value = answer.value = ""
	sending.value = true
	try {
		const result = await inspect(settings, (textOnly.value ? "用户确认的文字与问题" : mode.value) + " · " + question.value,
			content, controller.signal, () => valid() && !props.busy && !controller.signal.aborted &&
				baseUrl === props.settings.baseUrl && model === props.settings.model && apiKey === props.settings.apiKey, lease.value || undefined)
		if (request === controller && valid()) answer.value = result
	} catch (e) {
		if (!controller.signal.aborted) message.value = e instanceof Error ? e.message : "无法分析"
	} finally { if (request === controller) { request = undefined; sending.value = false } }
}
function share() {
	if (!window.confirm("仅在系统支持时选择「单个应用」。如只提供整个屏幕，请取消并手动选图。分屏保持目标可见，在 2 分钟内按需预览。画面先留在本机。")) return
	discard()
	message.value = ""
	bridge?.start()
}
function track() {
	if (!valid() || !ready.value || !preview.value?.width || !lease.value) return
	baseline = sketch(preview.value)
	tracking.value = true
	sampled = Date.now()
	until = sampled + 60_000
	message.value = "本机比较已开启，仅比较当前选区，60 秒后停止。"
}
function poll() {
	if (!bridge || !opened.value) return
	status.value = bridge.status()
	if (lease.value && !valid()) { discard(); message.value = "已释放上次共享的画面" }
	if (document.hidden || window.__noriAppPaused) return
	const data = JSON.parse(bridge.take() || "{}")
	if (data.error) message.value = data.error
	if (data.image && (!data.lease || (status.value === "active" && !sending.value && data.lease === bridge.version()))) {
		clearMarker()
		display(data.image, data.lease)
		frame.value = data.lease ? data.frame || "" : ""
		if (!frame.value) confirmed.value = false
		if (!data.lease) message.value = "已收到新图片，请重新确认选区"
	}
	if (tracking.value && Date.now() >= until) { endTracking(); message.value = "本次比较已结束" }
	if (tracking.value && Date.now() - sampled >= interval.value * 1000) { sampled = Date.now(); bridge.sample() }
}
async function open() {
	bridge?.previewVisible?.(true)
	opened.value = true
	await nextTick()
	if (!opened.value) return
	if (dialog.value && !dialog.value.open) dialog.value.showModal()
	clearInterval(timer)
	poll()
	timer = setInterval(poll, 500)
}
function shared() {
	if (!bridge?.opened()) return
	if (opened.value) discard()
	void open()
}
function interrupted() {
	if (!opened.value) return
	clearRequest()
	clearMarker()
	if (lease.value || tracking.value || bridge?.status() === "active") stop()
}
function onVisibility() { if (document.hidden) interrupted() }
function onResize() {
	confirmed.value = false
	clearMarker()
	cancelSelection()
	const shape = window.screen.orientation?.type || String(window.orientation)
	if (previousShape && previousShape !== shape) interrupted()
	previousShape = shape
}
onMounted(() => {
	host.__noriLookBack = back
	window.addEventListener("nori-open-look", shared)
	window.addEventListener("nori-app-pause", interrupted)
	document.addEventListener("visibilitychange", onVisibility)
	window.addEventListener("resize", onResize)
	onResize()
	shared()
})
onBeforeUnmount(() => {
	if (opened.value) close()
	if (host.__noriLookBack === back) delete host.__noriLookBack
	window.removeEventListener("nori-open-look", shared)
	window.removeEventListener("nori-app-pause", interrupted)
	document.removeEventListener("visibilitychange", onVisibility)
	window.removeEventListener("resize", onResize)
})
defineExpose({open})
</script>
<template>
<dialog v-if="opened" ref="dialog" class="look" aria-label="看这里" @cancel.prevent="close">
	<header><strong>看这里</strong><button @click="close">关闭并停止</button></header>
	<p>只看你选中的部分。预览和比较在本机完成，退出即释放，不写入聊天、记忆或日记。</p>
	<div class="tools">
		<button @click="pick">选一张图</button>
		<button v-if="bridge?.supported() && status === 'idle'" @click="share">共享单个应用</button>
		<template v-if="status !== 'idle'">
			<button :disabled="status !== 'active' || sending" @click="bridge?.sample()">看现在</button>
			<button @click="stop">暂停并撤销授权</button>
		</template>
	</div>
	<p v-if="status !== 'idle'">{{ status === 'active' ? "正在共享系统选定范围 · 保持目标可见" : "等待系统确认" }}</p>
	<div v-if="image" v-show="!textOnly">
		<div class="tools">
			<button :aria-pressed="tool === 'crop'" @click="tool = 'crop'">框选</button>
			<button :aria-pressed="tool === 'mask'" @click="tool = 'mask'">打码</button>
			<button :disabled="tracking" @click="reset">重置选区</button>
		</div>
		<label v-if="frame"><input type="checkbox" v-model="confirmed" @change="clearMarker">确认画面来自另一侧完整分屏，框选时让桌宠指向那里</label>
		<small>在原图上拖动矩形，检查下方实际发送的预览。可选光影、结构或配色。</small>
		<div class="picture">
			<img ref="source" :src="image" alt="本机原图" draggable="false" @load="updatePreview" @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="cancelSelection" @error="invalidate">
			<span v-if="selection" :style="{left:selection.x*100+'%',top:selection.y*100+'%',width:selection.width*100+'%',height:selection.height*100+'%'}"></span>
			<button v-else-if="marker" aria-label="隐藏选区标记" class="mark" :style="{left:marker.x*100+'%',top:marker.y*100+'%',width:marker.width*100+'%',height:marker.height*100+'%'}" @click="clearMarker"></button>
		</div>
		<small>将发送的选区</small>
		<canvas ref="preview" aria-label="裁剪及打码后的选区"></canvas>
		<div v-if="lease" class="tools">
			<select v-model="interval" :disabled="tracking" aria-label="比较频率"><option v-for="n in [5,10,20]" :key="n" :value="n">每 {{ n }} 秒</option></select>
			<button @click="tracking ? endTracking() : track()">{{ tracking ? '停止比较' : '只比较这一区域 · 1 分钟' }}</button>
		</div>
		<select v-model="mode" aria-label="观察角度" @change="endTracking();clearRequest()"><option>光影</option><option>结构</option><option>配色</option><option>阅读选中文字</option><option>排查报错</option></select>
		<button v-if="canRead" :disabled="detecting || !ready || sending" @click="detect">本机识别选区文字</button>
	</div>
	<label><input type="checkbox" :disabled="detecting" v-model="textOnly" @change="endTracking();clearRequest()">只发文字（可粘贴已核对的 OCR 结果）</label>
	<textarea :disabled="detecting || sending" v-model="question" maxlength="2400" @input="endOnRequest(($event.target as HTMLTextAreaElement).value)" rows="3" placeholder="想让我留意什么？" aria-label="选区问题" />
	<small v-if="busy">请先结束当前回复或节目任务，并确认全局安静已关闭。</small>
	<small>接收服务 {{ provider || "地址待修正" }} · {{ settings.model || '未选择模型' }}，预计 1 次请求。</small>
	<button v-if="sending" @click="clearRequest">停止分析</button>
	<button v-else :disabled="busy || !provider || detecting || (textOnly ? !question.trim() : !ready)" @click="submit">{{ textOnly ? '确认发送文字' : '确认发送预览选区' }}</button>
	<p role="status">{{ message }}</p>
	<article v-if="answer"><small>{{ textOnly ? '来自所选文字' : '来自上次截图' }}</small><p>{{ answer }}</p></article>
</dialog>
</template>
<style scoped>
.look{box-sizing:border-box;position:fixed;inset:0;margin:auto;padding:16px;width:min(94vw,480px);max-height:90dvh;overflow:auto;background:var(--px-panel);color:var(--fg);border:1px solid var(--ui-line-c);border-radius:16px;font-size:14px;line-height:1.55}
.look::backdrop{background:#020617ba}
header,.tools{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
header{position:sticky;top:-16px;background:var(--px-panel);z-index:2;padding:8px 0}
button,select,textarea{font:inherit;background:var(--px-panel-2);border:1px solid var(--ui-line-c);padding:8px;border-radius:8px;color:inherit;margin:5px 0;max-width:100%}
button[aria-pressed=true]{color:var(--px-cyan);border-color:currentColor}
button:disabled{opacity:.55}
label,textarea,small{display:block}
textarea{width:100%;box-sizing:border-box}
.picture{position:relative;width:fit-content;margin:auto;max-width:100%}
img,canvas{display:block;max-height:34vh;max-width:100%;margin:8px auto;touch-action:none}
.mark{background:transparent;padding:0;margin:0;border:0;border-radius:0;pointer-events:auto!important}
span,.mark{position:absolute;box-sizing:border-box;outline:2px solid orange;pointer-events:none}
article{white-space:pre-wrap;overflow-wrap:anywhere}
</style>

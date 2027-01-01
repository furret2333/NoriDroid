<template>
	<div class="probe">
		<small>仅发送一句测试问候，可能计费。不会写入聊天、记忆或日记。</small>
		<button v-if="busy" class="mini" type="button" @click="cancel">取消测试</button>
		<button v-else class="mini" type="button" :disabled="!canTest" @click="test">测试回复</button>
		<div v-if="result" role="status">{{ result }}</div>
	</div>
</template>

<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, watch} from "vue"
import type {ChatConnection} from "../composables/useAppSettings"
import {sendChat} from "../services/chat"
import {serviceEndpoint} from "../services/serviceEndpoint"

const props = defineProps<{connection: Readonly<ChatConnection>}>()
const canTest = computed(() => !!props.connection.baseUrl.trim() && !!serviceEndpoint(props.connection.baseUrl)
	&& !!props.connection.apiKey.trim() && !!props.connection.model.trim())
const result = ref("")
const busy = ref(false)
let job: AbortController | undefined
function cancel() {
	job?.abort()
	job = undefined
	busy.value = false
	result.value = ""
}
function visibility() { if (document.hidden) cancel() }
watch(() => [props.connection.baseUrl, props.connection.apiKey, props.connection.model], cancel, {flush: "sync"})
onMounted(() => {
	window.addEventListener("nori-app-pause", cancel)
	document.addEventListener("visibilitychange", visibility)
})
onBeforeUnmount(() => {
	cancel()
	window.removeEventListener("nori-app-pause", cancel)
	document.removeEventListener("visibilitychange", visibility)
})
async function test() {
	const {baseUrl, apiKey, model} = props.connection
	const endpoint = serviceEndpoint(baseUrl)
	if (!canTest.value || !endpoint || job) return
	const current = job = new AbortController()
	busy.value = true
	result.value = "等待模型回复…"
	const failed = "没有收到有效回复，请核对地址、密钥、模型 ID 和服务额度。"
	try {
		const reply = await sendChat(endpoint, apiKey.trim(), model.trim(), [
			{role: "user", content: "你好。这是连接测试，请只回复“你好”。", ts: Date.now()},
		], false, {signal: current.signal})
		if (current === job) result.value = reply.ok && reply.content?.trim() ? "测试成功，模型已回复。" : failed
	} catch {
		if (current === job) result.value = failed
	} finally {
		if (job === current) { job = undefined; busy.value = false }
	}
}
</script>

<style scoped>
.probe { display: grid; gap: 6px; color: var(--fg-2); font-size: 14px; line-height: 1.55; }
button { justify-self: start; padding: 8px 12px; color: var(--accent); background: transparent; border: 1px solid var(--line-strong); border-radius: var(--ui-radius-ctl); }
button:disabled { opacity: .5; }
</style>

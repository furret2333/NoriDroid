<template>
	<div class="connection-fields">
		<div class="settings-row">
			<label>API Base URL</label>
			<input v-model.trim="cfg.baseUrl" type="text" aria-label="API Base URL" autocomplete="off" spellcheck="false" />
			<small v-if="!endpoint" role="alert">请填写有效的 HTTPS 地址，不带密钥、查询参数或片段。旧地址可以直接修改。</small>
		</div>
		<div class="settings-row">
			<label>API Key</label>
			<SecretInput v-model="cfg.apiKey" label="文字服务 API Key" />
		</div>
		<div class="settings-row">
			<label>聊天模型</label>
			<div class="model-pick">
				<select v-model="cfg.model" aria-label="文字模型">
					<option value="" disabled>— 选择模型 —</option>
					<option v-if="cfg.model && !modelOptions.includes(cfg.model)" :value="cfg.model">{{ cfg.model }}</option>
					<option v-for="name in modelOptions" :key="name" :value="name">{{ name }}</option>
				</select>
				<button class="mini ripple" :disabled="!endpoint || !cfg.apiKey.trim()" @click="refresh">加载模型</button>
			</div>
			<div v-if="modelLoadMsg" role="status" class="hint">{{ modelLoadMsg }}</div>
			<input v-model.trim="cfg.model" type="text" aria-label="手填文字模型 ID" placeholder="或手动填写模型 ID" autocomplete="off" spellcheck="false" />
		</div>
		<div class="settings-row">
			<ConnectionProbe :connection="cfg" />
			<button class="mini" :disabled="!endpoint || !cfg.apiKey.trim() || !cfg.model.trim()" @click="save">{{ saved === 'ok' ? '✓ 已保存' : saved ? '重试保存' : '保存连接' }}</button>
			<small role="status">{{ saved && saved !== 'ok' ? saved : dirty ? '已填写 · 尚未保存，测试只使用当前填写的连接' : cfg.model && cfg.apiKey ? '连接已保存' : '填写后请保存连接' }}</small>
		</div>
	</div>
</template>

<script setup lang="ts">
import {computed, reactive, ref, watch} from "vue"
import type {ChatConnection} from "../composables/useAppSettings"
import {serviceEndpoint} from "../services/serviceEndpoint"
import {fetchModels} from "../services/chat"
import SecretInput from "./SecretInput.vue"
import ConnectionProbe from "./ConnectionProbe.vue"

const props = defineProps<{
	cfg: ChatConnection
	modelOptions: string[]
	saveConnection: (connection: ChatConnection, models: string[]) => string
}>()
const cfg = reactive({apiKey: props.cfg.apiKey, model: props.cfg.model, baseUrl: props.cfg.baseUrl})
const endpoint = computed(() => cfg.baseUrl.trim() ? serviceEndpoint(cfg.baseUrl) : undefined)
const dirty = computed(() => cfg.apiKey !== props.cfg.apiKey || cfg.model !== props.cfg.model || cfg.baseUrl !== props.cfg.baseUrl)
const saved = ref("")
const modelOptions = ref([...props.modelOptions])
const modelLoadMsg = ref("")
let request = 0
let receipt = 0
watch(() => [cfg.baseUrl, cfg.apiKey], () => {
	request++
	modelOptions.value = []
	modelLoadMsg.value = ""
}, {flush: "sync"})
watch(cfg, () => { saved.value = "" }, {flush: "sync"})
async function refresh() {
	if (!endpoint.value) return
	const id = ++request
	modelLoadMsg.value = "加载中…"
	try {
		const result = await fetchModels(endpoint.value, cfg.apiKey.trim())
		if (id !== request) return
		modelOptions.value = result.ok ? result.models ?? [] : []
		modelLoadMsg.value = modelOptions.value.length ? "请选择聊天模型" : "未取得列表，请重试或手填模型 ID。"
	} catch {
		if (id === request) modelLoadMsg.value = "加载失败，请重试。"
	}
}
function save() {
	if (!endpoint.value) return
	const connection = {apiKey: cfg.apiKey.trim(), model: cfg.model.trim(), baseUrl: endpoint.value}
	const result = props.saveConnection(connection, modelOptions.value)
	if (result !== "ok") { saved.value = "未能保存，请检查存储权限后重试。"; return }
	Object.assign(cfg, connection)
	saved.value = "ok"
	const id = ++receipt
	window.setTimeout(() => { if (receipt === id && saved.value === "ok") saved.value = "" }, 850)
}
defineExpose({dirty})
</script>

<style scoped>
.connection-fields { padding: 0 12px; }
.settings-row { display: grid; min-width: 0; gap: 7px; padding: 9px 0; font-size: 13px; color: var(--fg-2); }
.settings-row + .settings-row { border-top: 1px solid var(--line-soft); }
.model-pick { display: flex; gap: 8px; }
select, input, button {
	min-width: 0; min-height: 40px; font-size: 14px; padding: 8px 10px;
	color: var(--fg); background: var(--px-panel); border: 1px solid var(--line-strong); border-radius: var(--ui-radius-ctl);
}
select { flex: 1; }
input { width: 100%; box-sizing: border-box; }
button { color: var(--accent); }
button:disabled { opacity: .5; }
small, .hint { font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
</style>

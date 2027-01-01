<template>
	<dialog ref="dialog" class="intro-mask" aria-labelledby="intro-title" @cancel.prevent="back" @click.self="close">
		<section class="intro">
			<header class="intro-head">
				<span v-if="step >= 0" class="intro-step">第 {{ step + 1 }} / {{ titles.length }} 步</span><span v-else>Nori</span>
				<button class="mini intro-skip" type="button" @click="close">稍后再说</button>
			</header>
			<h2 id="intro-title" ref="heading" class="intro-title" tabindex="-1">{{ step < 0 ? "你好呀。今天想一起做什么？" : titles[step] }}</h2>
			<div :key="step" class="intro-body">
				<template v-if="step < 0">
					<div class="welcome" aria-hidden="true"></div>
					<div class="choices">
						<button class="mini" @click="move(0)">和我聊聊天</button>
						<button class="mini" @click="emit('study')">先坐一会儿</button>
						<button class="mini" @click="emit('customize', 'model')">选择角色形象</button>
					</div>
					<p>自习室可以离线使用。角色形象和人设可稍后在设置里下载。</p>
				</template>
				<template v-else-if="step === 0">
					<p>聊天、记忆和日记会保存在手机的 <b>Download/NoriDroid</b> 目录。</p>
					<p role="status">{{ allFilesAccess ? '已允许访问所有文件。' : storageReady ? '基础存储已就绪。' : '尚未取得存储权限。' }}</p>
					<button v-if="!storageReady" class="mini" @click="emit('requestStorage')">允许读写存储</button>
					<template v-if="storageReady && !allFilesAccess">
						<p>Android 11 及以上重装后，要读取旧记录，请先打开「所有文件访问权限」，再重新打开应用。</p>
						<button class="mini" @click="emit('requestAllFiles')">管理所有文件访问权限</button>
					</template>
					<details>
						<summary>关于项目与致谢</summary>
						<p>本项目为同人二创，与原作无关。此版本由小桧（inori 一群 · 471419518）重构，原版 DeepEr 由洱海及亓才孑制作，两版可共存。</p>
						<p>感谢白夜 Tira 以及 I_Nori 制作组。欢迎在项目仓库反馈问题。</p>
						<div class="intro-links">
							<button class="mini intro-repo" @click="emit('openUrl', repoUrl)">项目仓库</button>
							<button class="mini intro-steam" @click="emit('openUrl', steamUrl)">加入 Steam 愿望单</button>
						</div>
					</details>
				</template>
				<template v-else-if="step === 1">
					<p v-if="usingDeepSeek">已填好 DeepSeek 的 API 地址。粘贴你的 API Key，点「加载模型列表」选择文字模型，再点「保存并聊天」。</p>
					<p v-else>使用其他服务商时，请填写该服务商的 API 地址和 API Key，再选择或手填文字模型 ID。</p>
					<label>API 地址<input v-model.trim="form.baseUrl" type="url" spellcheck="false" autocomplete="off" /></label>
					<p v-if="form.baseUrl && !endpoint" role="alert">请使用 HTTPS 服务地址，不要填写密钥、查询参数或片段。</p>
					<div>API Key<SecretInput v-model="form.apiKey" label="文字服务 API Key" /></div>
					<details v-if="usingDeepSeek"><summary>如何获取 DeepSeek API Key？</summary>
						<p>登录 DeepSeek 开放平台，创建 API Key，复制后粘贴到上方的密钥框。</p>
						<button class="mini" @click="emit('openUrl', deepseekKeysUrl)">打开 DeepSeek 密钥页</button>
					</details>
					<p v-else>如需使用 DeepSeek，请先将 API 地址改为 {{ DEFAULT_CHAT_BASE_URL }}。</p>
					<label>文字模型 ID<input v-model.trim="form.model" spellcheck="false" autocomplete="off" placeholder="从列表选择，或输入服务商提供的 ID" /></label>
					<div class="intro-links">
						<button class="mini" :disabled="loading || !endpoint || !form.apiKey" @click="loadModels">{{ loading ? '正在加载…' : '加载模型列表' }}</button>
						<select v-if="models.length" aria-label="选择文字模型" :value="models.includes(form.model) ? form.model : ''" @change="form.model = ($event.target as HTMLSelectElement).value">
							<option value="" disabled>选择模型</option>
							<option v-for="name in models" :key="name" :value="name">{{ name }}</option>
						</select>
					</div>
					<p v-if="listResult" role="status">{{ listResult }}</p>
					<p>聊天可能产生费用。可稍后在设置中开启朗读。</p>
					<ConnectionProbe :connection="form" />
					<p v-if="feedback" role="status">{{ feedback }}</p>
				</template>
			</div>
			<footer v-if="step >= 0" class="intro-foot">
				<button class="mini intro-prev" @click="back">上一步</button>
				<button v-if="step === 0" class="mini intro-next" @click="move(1)">配置文字聊天</button>
				<button v-else class="mini intro-next" @click="save">保存并聊天</button>
			</footer>
		</section>
	</dialog>
</template>

<script setup lang="ts">
import {computed, nextTick, onMounted, reactive, ref, watch} from "vue"
import type {ChatConnection} from "../composables/useAppSettings"
import {fetchModels} from "../services/chat"
import {DEFAULT_CHAT_BASE_URL, serviceEndpoint} from "../services/serviceEndpoint"
import ConnectionProbe from "./ConnectionProbe.vue"
import SecretInput from "./SecretInput.vue"

const props = defineProps<{
	connection: Readonly<ChatConnection>
	saveConnection: (connection: ChatConnection, models: string[]) => string
	storageReady: boolean
	allFilesAccess: boolean
}>()
const emit = defineEmits<{
	study: []; close: []; stepChange: []; openUrl: [url: string]; requestStorage: []; requestAllFiles: []
	chat: []; customize: [target: "model"]
}>()
const repoUrl = "https://github.com/furret2333/NoriDroid"
const steamUrl = "https://store.steampowered.com/app/4996280/I_NORI/?beta=0"
const deepseekKeysUrl = "https://platform.deepseek.com/api_keys"
const dialog = ref<HTMLDialogElement>()
const heading = ref<HTMLElement>()
const titles = ["准备手机存储", "连接文字模型"]
const step = defineModel<number>("step", {required: true})
const {baseUrl, apiKey, model} = props.connection
const form = reactive({baseUrl, apiKey, model})
const feedback = ref("")
const listResult = ref("")
const models = ref<string[]>([])
const loading = ref(false)
function close() {
	if ((baseUrl !== form.baseUrl || apiKey !== form.apiKey || model !== form.model) &&
		!window.confirm("放弃未保存的连接设置？")) return
	emit("close")
}
function back() {
	if (step.value <= 0) {
		if (step.value < 0) close()
		else if ((baseUrl === form.baseUrl && apiKey === form.apiKey && model === form.model) ||
			window.confirm("放弃未保存的连接设置并返回？")) {
			Object.assign(form, {baseUrl, apiKey, model})
			move(-1)
		}
	} else move(step.value - 1)
}
defineExpose({back})
const endpoint = computed(() => form.baseUrl.trim() ? serviceEndpoint(form.baseUrl) : undefined)
const usingDeepSeek = computed(() => endpoint.value === DEFAULT_CHAT_BASE_URL || endpoint.value === DEFAULT_CHAT_BASE_URL + "/v1")
const move = (to: number) => {
	step.value = to
	emit("stepChange")
	nextTick(() => heading.value?.focus())
}
watch(() => [form.baseUrl, form.apiKey], () => {
	models.value = []
	listResult.value = ""
	feedback.value = ""
})
const loadModels = async () => {
	const {baseUrl, apiKey} = form
	if (!endpoint.value || !apiKey || loading.value) return
	loading.value = true
	listResult.value = ""
	try {
		const result = await fetchModels(endpoint.value, apiKey)
		if (form.baseUrl !== baseUrl || form.apiKey !== apiKey) return
		models.value = result.ok ? (result.models ?? []) : []
		if (!form.model && models.value.length) form.model = models.value[0]
		listResult.value = result.ok && models.value.length ? "已读取模型列表，可选择模型。" : "未能取得模型列表。请核对地址和密钥并重试，也可手动填写模型 ID。"
	} finally {
		loading.value = false
	}
}
const save = () => {
	if (!endpoint.value || !form.apiKey || !form.model) {
		feedback.value = "请填写有效的 HTTPS 地址、API Key 和文字模型 ID。"
		return
	}
	const result = props.saveConnection({...form, baseUrl: endpoint.value}, models.value)
	if (result !== "ok") {
		feedback.value = "设置保存失败。请返回上一步检查存储权限，然后重试。"
		return
	}
	feedback.value = ""
	dialog.value?.close?.()
	emit("chat")
}
onMounted(() => {
	// Older Android WebViews may lack the native modal method.
	if (dialog.value?.showModal) dialog.value.showModal()
	else dialog.value?.setAttribute("open", "")
	heading.value?.focus()
})
</script>

<style scoped lang="less">
@import "../assets/style/dialog-controls.less";
.intro-mask[open] {
	position: fixed; inset: 0; z-index: 80;
	width: 100%; height: 100%; max-width: none; max-height: none;
	margin: 0; padding: 0; border: 0; background: rgba(2, 6, 23, .72);
	display: flex; align-items: center; justify-content: center;
}
.intro {
	box-sizing: border-box; width: ~"min(calc(100% - 28px), 416px)";
	max-height: calc(100% - 24px); display: flex; flex-direction: column;
	padding: 18px; color: var(--fg); background: var(--px-panel);
	border: var(--ui-line-w) solid var(--ui-line-c-soft);
	border-radius: var(--ui-radius-panel); box-shadow: var(--ui-shadow);
}
.intro-head, .intro-foot, .intro-links { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.intro-head { justify-content: space-between; }
.intro-step, summary { color: var(--accent); font-size: 13px; }
.intro-title { margin: 12px 0; font-size: 20px; line-height: 1.45; }
.intro-body { overflow-y: auto; touch-action: pan-y; overscroll-behavior: contain; }
.intro-body p { font-size: 14px; line-height: 1.65; color: var(--fg-2); margin: 0 0 10px; overflow-wrap: anywhere; }
.intro-body label { display: grid; gap: 5px; font-size: 13px; margin: 8px 0; }
.intro-body input, .intro-body select {
	box-sizing: border-box; width: 100%; padding: 8px; color: var(--fg);
	background: var(--px-panel); border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-ctl);
}
.intro-body details { margin: 10px 0; }
.intro-body summary { cursor: pointer; padding: 6px 0; }
.intro-foot { padding-top: 12px; border-top: 1px solid var(--ui-line-c-soft); margin-top: 12px; }
.intro .mini { padding: 9px 12px; min-height: 44px; }
.intro-next { margin-left: auto; background: var(--accent); color: #06121f; }
.welcome {
	height: clamp(104px, 25vh, 224px);
	background: url('../assets/study-arg.webp') center 6% / auto 119% no-repeat, url('../assets/study-room.jpg') center 45% / cover;
	border-radius: var(--ui-radius-ctl);
}
.choices { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.choices .mini { min-height: 46px; }
.choices .mini:first-child { color: #082935; background: #8ce0d5; }
.choices .mini:last-child { grid-column: span 2; background: transparent; border-color: transparent; }
</style>

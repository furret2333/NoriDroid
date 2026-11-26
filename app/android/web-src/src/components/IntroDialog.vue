<template>
	<dialog ref="dialog" class="intro-mask" aria-labelledby="intro-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
		<section class="intro">
			<header class="intro-head">
				<span class="intro-step">第 {{ step + 1 }} / {{ titles.length }} 步</span>
				<button class="mini intro-skip" type="button" @click="emit('close')">稍后再说</button>
			</header>
			<h2 id="intro-title" ref="heading" class="intro-title" tabindex="-1">{{ titles[step] }}</h2>
			<div :key="step" class="intro-body">
				<template v-if="step === 0">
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
					<p>填写同一家服务商提供的 API 地址和密钥。文字聊天按服务商规则计费。</p>
					<label>API 地址<input v-model.trim="form.baseUrl" type="url" spellcheck="false" autocomplete="off" /></label>
					<label>API Key<input v-model.trim="form.apiKey" type="password" spellcheck="false" autocomplete="off" /></label>
					<details><summary>使用 DeepSeek？</summary>
						<p>在 DeepSeek 创建密钥，将上方地址设为 https://api.deepseek.com。</p>
						<button class="mini" @click="emit('openUrl', deepseekKeysUrl)">打开 DeepSeek 密钥页</button>
					</details>
					<label>文字模型 ID<input v-model.trim="form.model" spellcheck="false" autocomplete="off" placeholder="从列表选择，或输入服务商提供的 ID" /></label>
					<div class="intro-links">
						<button class="mini" :disabled="loading || !endpointValid || !form.apiKey" @click="loadModels">{{ loading ? '正在加载…' : '加载模型列表' }}</button>
						<select v-if="models.length" aria-label="选择文字模型" :value="models.includes(form.model) ? form.model : ''" @change="form.model = ($event.target as HTMLSelectElement).value">
							<option value="" disabled>选择模型</option>
							<option v-for="name in models" :key="name" :value="name">{{ name }}</option>
						</select>
					</div>
					<p v-if="feedback" role="status">{{ feedback }}</p>
				</template>
				<template v-else-if="step === 2">
					<p>文字模型 {{ form.model }} 已保存。想听 Nori 说话，可以选择 Fish Audio 或千问，填入密钥并试听。</p>
					<button class="mini" @click="emit('voice')">配置并试听语音</button>
					<button class="mini" @click="emit('openUrl', qianwenKeysUrl)">千问密钥页</button>
				</template>
				<template v-else>
					<p>已保存文字模型 <b>{{ form.model }}</b>。{{ hasAttachment ? '当前草稿带有图片或日记引用，打开聊天即可查看并发送。' : '写下想说的话，回复会出现在聊天记录里。' }}</p>
					<label v-if="!hasAttachment">给 Nori 的消息<input v-model="draft" placeholder="例如：你好，Nori！" /></label>
					<details><summary>设置 Live2D 模型</summary>
						<p>Live2D 模型可在模型页下载。</p>
						<div class="intro-links">
							<button class="mini" @click="emit('customize', 'model')">选择 Live2D 模型</button>
						</div>
					</details>
				</template>
			</div>
			<footer class="intro-foot">
				<button v-if="step" class="mini intro-prev" @click="move(step - 1)">上一步</button>
				<button v-if="step === 0" class="mini intro-next" @click="move(1)">配置文字聊天</button>
				<button v-else-if="step === 1" class="mini intro-next" @click="save">保存并继续</button>
				<button v-else-if="step === 2" class="mini intro-next" @click="move(3)">继续到聊天</button>
				<button v-else class="mini intro-next" @click="emit('chat', canSend)">{{ canSend ? '发送并打开聊天' : '打开聊天' }}</button>
			</footer>
		</section>
	</dialog>
</template>

<script setup lang="ts">
import {computed, nextTick, onMounted, reactive, ref, watch} from "vue"
import type {ChatConnection} from "../composables/useAppSettings"
import {fetchModels} from "../services/chat"

const props = defineProps<{
	connection: Readonly<ChatConnection>
	saveConnection: (connection: ChatConnection, models: string[]) => string
	storageReady: boolean
	allFilesAccess: boolean
	hasAttachment: boolean
}>()
const emit = defineEmits<{
	close: []; stepChange: []; openUrl: [url: string]; requestStorage: []; requestAllFiles: []
	chat: [sendDraft: boolean]; customize: [target: "model"]; voice: []
}>()
const draft = defineModel<string>("draft", {required: true})
const repoUrl = "https://github.com/furret2333/NoriDroid"
const steamUrl = "https://store.steampowered.com/app/4996280/I_NORI/?beta=0"
const deepseekKeysUrl = "https://platform.deepseek.com/api_keys"
const qianwenKeysUrl = "https://platform.qianwenai.com/home/api-keys"
const dialog = ref<HTMLDialogElement>()
const heading = ref<HTMLElement>()
const titles = ["准备手机存储", "连接文字模型", "让 Nori 开口说话", "和 Nori 说句话"]
const step = defineModel<number>("step", {required: true})
const {baseUrl, apiKey, model} = props.connection
const form = reactive({baseUrl, apiKey, model})
const feedback = ref("")
const models = ref<string[]>([])
const loading = ref(false)
const canSend = computed(() => !!draft.value.trim() && !props.hasAttachment)
const endpointValid = computed(() => {
	try { return ["https:", "http:"].includes(new URL(form.baseUrl).protocol) } catch { return false }
})
const move = (to: number) => {
	step.value = to
	emit("stepChange")
	nextTick(() => heading.value?.focus())
}
watch(() => [form.baseUrl, form.apiKey], () => {
	models.value = []
	feedback.value = ""
})
const loadModels = async () => {
	const {baseUrl, apiKey} = form
	loading.value = true
	feedback.value = ""
	try {
		const result = await fetchModels(baseUrl, apiKey)
		if (form.baseUrl !== baseUrl || form.apiKey !== apiKey) return
		models.value = result.ok ? (result.models ?? []) : []
		if (!form.model && models.value.length) form.model = models.value[0]
		feedback.value = result.ok && models.value.length ? "已读取模型列表，可选择模型。" : "未能取得模型列表。请核对地址和密钥并重试，也可手动填写模型 ID。"
	} finally {
		loading.value = false
	}
}
const save = () => {
	if (!endpointValid.value || !form.apiKey || !form.model) {
		feedback.value = "请填写有效的 HTTP(S) 地址、API Key 和文字模型 ID。"
		return
	}
	const result = props.saveConnection({...form}, models.value)
	if (result !== "ok") {
		feedback.value = "设置保存失败。请返回上一步检查存储权限，然后重试。"
		return
	}
	move(2)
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
.intro-body { overflow-y: auto; overscroll-behavior: contain; }
.intro-body p { font-size: 14px; line-height: 1.65; color: var(--fg-2); margin: 0 0 10px; overflow-wrap: anywhere; }
.intro-body label { display: grid; gap: 5px; font-size: 13px; margin: 8px 0; }
.intro-body input, .intro-body select {
	box-sizing: border-box; width: 100%; padding: 8px; color: var(--fg);
	background: var(--px-panel); border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-ctl);
}
.intro-body details { margin: 10px 0; }
.intro-body summary { cursor: pointer; padding: 6px 0; }
.intro-foot { padding-top: 12px; border-top: 1px solid var(--ui-line-c-soft); margin-top: 12px; }
.intro .mini { padding: 9px 12px; }
.intro-next { margin-left: auto; background: var(--accent); color: #06121f; }
</style>

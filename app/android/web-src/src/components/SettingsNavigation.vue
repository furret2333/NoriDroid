<template>
	<section class="settings-tools">
		<input v-model.trim="query" type="search" aria-label="搜索设置" placeholder="搜索设置，如语音、模型、字体" maxlength="60" />
		<div class="shortcuts">
			<button v-for="entry in shortcuts" :key="entry.key" :aria-expanded="panel === entry.key"
				@click="panel = panel === entry.key ? undefined : entry.key">{{ entry.label }}</button>
		</div>
		<div v-if="downloads" class="download-all">
			<div>
				<button v-if="!downloads.state.busy" type="button" :disabled="resourceBusy" @click="downloads.start(mirror)">一键下载</button>
				<button v-else type="button" :disabled="downloads.state.stopping" @click="downloads.stop">
					{{ downloads.state.stopping ? "正在停止…" : "停止下载" }}
				</button>
				<span>补齐形象、音乐、音效、参考音频和可用场景。无人设时会启用官方人设。建议使用 Wi-Fi。</span>
			</div>
			<p v-if="downloads.state.notice" role="status">{{ downloads.state.notice }}</p>
		</div>
		<div v-if="query" class="results">
			<button v-for="entry in found" :key="entry.key" @click="go(entry.key)">{{ entry.label }} ↗</button>
			<span v-if="!found.length">没有找到相关设置。</span>
		</div>
		<div v-if="panel" class="center">
			<button class="back" @click="panel = undefined">‹ 收起</button>
			<DataCenter v-if="panel === 'data'" />
			<UsageCenter v-else-if="panel === 'usage'" />
			<ResourceCenter v-else v-model:mirror="mirror" @busy="resourceBusy = $event" @refresh="(kind, id) => emit('refresh', kind, id)" />
		</div>
	</section>
</template>

<script setup lang="ts">
import {computed, inject, nextTick, ref} from "vue"
import DataCenter from "./DataCenter.vue"
import UsageCenter from "./UsageCenter.vue"
import ResourceCenter from "./ResourceCenter.vue"

import {downloadsKey} from "../composables/useResourceDownloads"

const downloads = inject(downloadsKey)
const resourceBusy = ref(false)
const mirror = ref(0)
const emit = defineEmits<{
	open: [panel: "about" | "model" | "tts" | "memories" | "touch"]
	refresh: [kind: string, id: string]
}>()
const tab = defineModel<"basic" | "advanced">("tab", {required: true})
const shortcuts = [
	{key: "data", label: "数据与备份", tags: "迁移 备份 恢复 缓存 清理 导出 导入"},
	{key: "usage", label: "API 用量", tags: "账单 额度 费用 用量 token 预算"},
	{key: "resources", label: "资源管理", tags: "安装 一键下载 音效 人设 参考音频 资源管理 更新 换源 场景 Live2D 模型"},
]
const entries = [...shortcuts,
	{key: "model", label: "角色形象", tags: "选择 下载 Live2D 模型"},
	{key: "basic-connection", label: "聊天服务", tags: "接口 API 地址 密钥 文字模型 测试回复 HTTPS"},
	{key: "tts", label: "语音服务", tags: "朗读 声音 音色 克隆 TTS 千问 CosyVoice Fish 密钥 余额 试听"},
	{key: "memories", label: "记忆库", tags: "记忆 目标 摘要 画像"},
	{key: "touch", label: "互动设置", tags: "抚摸 摸头 触摸"},
	{key: "display", label: "显示与性能", tags: "帧率 分辨率 气泡"},
	{key: "storage", label: "数据与存储", tags: "授权 文件 目录 权限 自检"},
	{key: "basic-music", label: "声音与陪伴", tags: "背景音乐 音量 音效 BGM 静音 安静 主动搭话"},
	{key: "memory", label: "记忆与互动", tags: "记忆提取 自动整理 头部跟随 表情 召回 思考 历史"},
	{key: "window", label: "窗口与手势", tags: "悬浮窗 拖动 缩放"},
	{key: "about", label: "帮助与关于", tags: "许可 隐私 在线人数 匿名心跳"},
	{key: "basic-float", label: "悬浮窗", tags: "授权 小窗 重置位置"},
	{key: "tools", label: "更多工具", tags: "动作 表情"},
	{key: "basic-font", label: "外观与显示", tags: "字体 文楷 外观 主题 动态背景 数据海 深海 画质"},
	{key: "basic-persona", label: "人设与互动", tags: "人设文案 提示词 导入 下载"},
	{key: "basic-preferences", label: "安静与主动搭话", tags: "安静 时间"},
]
const panel = ref<string>()
const query = ref("")
function back() {
	if (query.value) { query.value = ""; return true }
	if (panel.value) { panel.value = undefined; return true }
	return false
}
defineExpose({back})
const found = computed(() => entries.filter(item => (item.label + " " + item.tags).toLowerCase().includes(query.value.toLowerCase())))
async function go(key: string) {
	query.value = ""
	if (shortcuts.some(item => item.key === key)) { panel.value = key; return }
	panel.value = undefined
	if (key === "about" || key === "model" || key === "tts" || key === "memories" || key === "touch") { emit("open", key); return }
	const basic = key.startsWith("basic-")
	tab.value = basic ? "basic" : "advanced"
	await nextTick()
	const target = document.querySelector<HTMLElement>(basic ? ".settings-basic-group-" + key.slice(6) : "#settings-" + key)
	if (!target) return
	if (target instanceof HTMLDetailsElement) target.open = true
	target.style.scrollMarginTop = "60px"
	target.scrollIntoView({block: "start"})
}
</script>

<style scoped>
.settings-tools, .center { display: grid; gap: 8px; min-width: 0; }
.shortcuts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.download-all > div { display: flex; align-items: center; gap: 10px; }
.download-all button { flex: none; background: var(--accent); color: #102638; padding-inline: 14px; font-weight: 600; }
.download-all button:disabled { opacity: .6; }
.download-all span, .download-all p { font-size: 12px; color: var(--fg-2); line-height: 1.55; }
.download-all p { margin: 5px 0 0; color: var(--accent); overflow-wrap: anywhere; }
.results { display: flex; flex-wrap: wrap; gap: 6px; }
input, button {
	font: inherit; font-size: 13px; padding: 8px; min-width: 0; min-height: 44px; color: var(--fg);
	background: var(--px-panel); border: 1px solid var(--line-strong); border-radius: var(--ui-radius-ctl);
}
button[aria-expanded=true], .back { color: var(--accent); }
.center { padding: 10px; border: 1px solid var(--line-strong); border-radius: var(--ui-radius-card); }
.back { justify-self: start; }
</style>

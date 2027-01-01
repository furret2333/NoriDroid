<template>
	<section class="resources" aria-label="资源管理">
		<h3>资源</h3>
		<p>安装和回退会影响主窗口与悬浮窗。资源只保留上一版，操作前请暂停播放。</p>
		<div class="commands">
			<button :disabled="busy" @click="run('status')">检查本机</button>
			<button v-if="catalog?.origins.length" :disabled="busy" @click="run('refresh')">更新目录</button>
			<button v-if="localBusy" @click="cancel">取消</button>
		</div>
		<p v-if="notice" role="status">{{ notice }}</p>
		<template v-if="catalog">
			<h4>已安装</h4>
			<div v-for="local in catalog.installed" :key="local.kind + local.id" class="item">
				<b>{{ labels[local.kind] }} · {{ local.id }}</b>
				<span>本机 {{ local.version }}</span>
				<button v-if="local.previous && matching(local.id, local.kind)" :disabled="busy"
					@click="rollback(local.id, local.kind, local.previous)">切回 {{ local.previous }}</button>
			</div>
			<p v-if="!catalog.installed.length">暂无下载的模型、声音包或自习室场景。</p>
			<p>预设参考声音{{ catalog.voice ? "已缓存" : "未缓存" }}。一键下载只缓存参考音频，复刻时才会上传。</p>
			<h4>可用目录</h4>
			<p v-if="!catalog.origins.length">当前使用默认下载地址，可在上方一键下载。</p>
			<template v-else>
				<p v-if="catalog.updated">最近核对 {{ new Date(catalog.updated).toLocaleString("zh-CN") }}</p>
				<p v-else>点击「更新目录」查询可用版本。不会发送账户密钥或聊天内容。</p>
				<label>文件来源
					<select v-model.number="mirror" :disabled="busy">
						<option v-for="(origin, i) of catalog.origins" :key="origin" :value="i">{{ i ? '备用' : '主站' }} · {{ origin }}</option>
					</select>
				</label>
				<article v-for="item in catalog.items" :key="item.id" class="item">
					<b>{{ labels[item.kind] }} · {{ item.id }}</b>
					<span>{{ installed(item) || "未安装" }} → {{ item.version }}
						<template v-if="item.bytes"> · {{ (item.bytes / 1048576).toFixed(2) }} MiB</template>
					</span>
					<p v-if="item.notes">{{ item.notes }}</p>
					<small>许可 · {{ item.license }}</small>
					<small v-if="item.dependencies.length">依赖 · {{ item.dependencies.join("、") }}</small>
					<span v-if="canInstall(catalog, item)">{{ canInstall(catalog, item) }}</span>
					<button v-else :disabled="busy" @click="install(item)">{{ installed(item) === item.version ? '重新安装' : '下载并安装' }}</button>
				</article>
			</template>
		</template>
	</section>
</template>

<script setup lang="ts">
import {computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch} from "vue"
import {canInstall, resourceAction, type ResourceItem, type ResourceSnapshot} from "../services/resources"

import {downloadsKey} from "../composables/useResourceDownloads"

const downloads = inject(downloadsKey)
const emit = defineEmits<{
	busy: [value: boolean]
	refresh: [kind: string, id: string]
}>()
const labels = {model: "模型", bgm: "背景音乐", sfx: "音效", scene: "自习室场景", voice: "参考声音", persona: "人设"}
const catalog = shallowRef<ResourceSnapshot>()
const mirror = defineModel<number>("mirror", {default: 0})
const notice = ref("")
const localBusy = ref(false)
const busy = computed(() => localBusy.value || downloads?.state.busy)
watch(localBusy, value => emit("busy", value), {flush: "sync"})
watch(() => downloads?.state.revision, () => void run("status"))
const matching = (id: string, kind: string) => catalog.value?.items.find(i => i.id === id && i.kind === kind)
const installed = (item: ResourceItem) => catalog.value?.installed.find(i => i.id === item.id && i.kind === item.kind)?.version
let current: AbortController | undefined
let disposed = false
function cancel() {
	current?.abort()
	notice.value = "正在取消，请稍候…"
}
async function run(action: Parameters<typeof resourceAction>[0], item?: ResourceItem) {
	if (busy.value || disposed) return
	localBusy.value = true
	const task = current = new AbortController()
	notice.value = action === "install" ? "正在下载并检查文件，保持本页打开。" : "正在检查…"
	try {
		const version = await resourceAction(action, task.signal, item, mirror.value)
		if (disposed) return
		catalog.value = version
		notice.value = item ? "版本已切换。自习室和悬浮窗将在下次打开时读取新版。" : ""
		if (item) emit("refresh", item.kind, item.id)
	} catch (error) {
		notice.value = error instanceof Error ? error.message : "操作失败，可重试。"
	} finally {
		localBusy.value = false
		current = undefined
	}
}
function install(item: ResourceItem) {
	if (!catalog.value || canInstall(catalog.value, item)) return
	void run("install", item)
}
function rollback(id: string, kind: string, old: string) {
	const entry = matching(id, kind)
	if (entry && window.confirm("将 " + id + " 切回 " + old + "？")) void run("rollback", entry)
}
onMounted(() => void run("status"))
onBeforeUnmount(() => { disposed = true; emit("busy", false); current?.abort() })
</script>

<style scoped>
.resources, .item { display: grid; min-width: 0; gap: 8px; overflow-wrap: anywhere; }
.resources { font-size: 14px; color: var(--fg); }
.item { padding: 10px 0; border-top: 1px solid var(--line-soft); }
h3, h4, p { margin: 0; }
h4 { margin-top: 8px; color: var(--accent); }
p, span, small { color: var(--fg-2); font-size: 13px; line-height: 1.65; }
.commands { display: flex; flex-wrap: wrap; gap: 6px; }
button, select { font: inherit; max-width: 100%; color: var(--accent); background: var(--px-panel); border: 1px solid var(--line-strong); min-height: 38px; border-radius: var(--ui-radius-ctl); padding: 7px 10px; }
button:disabled { opacity: .5; }
</style>

<script setup lang="ts">
import {computed, onBeforeUnmount, ref, watch} from "vue"
import type {useRadioSubscriptions} from "../composables/useRadioSubscriptions"
import {FeedError} from "../services/radio/feed"
import {chooseDocument} from "../services/transfer/archive"
import {additions, frequencies, maxSubscriptions, parseOpml, readSubscription, rssHubUrl, shows, toOpml, type Show, type Subscription} from "../services/radio/subscriptions"

const {subs} = defineProps<{subs: ReturnType<typeof useRadioSubscriptions>}>()
const emit = defineEmits<{changed: []; browse: [source: string]}>()
const group = ref<string>()
const groups = computed(() => [...new Set(subs.list.map(row => row.group || ""))])
const filtered = computed(() => subs.rows.filter(row => group.value === undefined || row.entry.group === group.value))
watch(groups, names => {
	if (group.value !== undefined && !names.includes(group.value)) group.value = undefined
})
const period = (minutes = 30) => minutes < 60 ? minutes + " 分钟" : minutes / 60 + " 小时"
const panel = ref<HTMLDetailsElement>()
const mode = ref<"rss" | "shows" | "opml">("rss")
const input = ref("")
const instance = ref("")
const hub = computed(() => mode.value === "rss" && /^rsshub:\/\//i.test(input.value.trim()))
const results = ref<Show[]>([])
const preview = ref<Awaited<ReturnType<typeof readSubscription>>>()
const batch = ref<ReturnType<typeof parseOpml>>()
const notice = ref("")
const loading = ref(false)
let job: AbortController | undefined
function reset() {
	job?.abort()
	job = undefined
	loading.value = false
	notice.value = ""
	preview.value = undefined
	batch.value = undefined
	results.value = []
}
function back() {
	if (!panel.value?.open) return false
	panel.value.open = false
	reset()
	return true
}
defineExpose({back})
onBeforeUnmount(reset)
async function run(action: (signal: AbortSignal) => Promise<void>) {
	if (loading.value) return
	notice.value = ""
	preview.value = undefined
	batch.value = undefined
	const controller = job = new AbortController()
	loading.value = true
	try { await action(controller.signal) }
	catch (err) {
		if (!controller.signal.aborted) {
			notice.value = err instanceof FeedError && err.code === "denied" && mode.value === "rss"
				? "该站拒绝访问、跳转受限或解析到非公网地址，请检查网络和最终订阅地址。"
				: err instanceof Error ? err.message : "操作失败，请重试"
		}
	} finally {
		if (job === controller) loading.value = false
	}
}
function search() {
	if (mode.value === "rss") {
		const url = hub.value ? rssHubUrl(input.value.trim(), instance.value) : input.value.trim()
		if (!url) { notice.value = "请填写有效的公开 HTTPS 实例地址和 RSSHub 路由"; return }
		return inspect({url, name: ""})
	}
	results.value = []
	void run(async signal => {
		const rows = await shows(input.value, signal)
		if (signal.aborted) return
		results.value = rows
		if (!rows.length) notice.value = "没有找到节目，换个关键词试试"
	})
}
function inspect(entry: Subscription) {
	void run(async signal => {
		if (!additions(subs.list, [entry]).length) throw Error("请检查公开 HTTPS 地址、重复订阅或订阅数量上限")
		const result = await readSubscription(entry, signal)
		if (!signal.aborted) preview.value = result
	})
}
function add() {
	const entries = preview.value ? [preview.value.entry] : batch.value?.rows || []
	if (!subs.add(entries, preview.value?.items)) {
		notice.value = subs.error || "没有可添加的新订阅"
		return
	}
	reset()
	group.value = undefined
	input.value = ""
	notice.value = "已添加 " + entries.length + " 个订阅，可在「关注」查看。"
	emit("changed")
}
function remove(id: string) {
	subs.remove(id)
	emit("changed")
}
function transfer(save: boolean) {
	void run(async signal => {
		const raw = await chooseDocument(save ? toOpml(subs.list) : undefined, signal, true)
		if (signal.aborted) return
		if (save) notice.value = "已导出订阅清单"
		else batch.value = parseOpml(raw, subs.list)
	})
}
const tabs = {rss: "RSS / Atom", shows: "播客整档", opml: "OPML"}
</script>

<template>
<details ref="panel" class="subscriptions" @toggle="!panel?.open && reset()">
	<summary>我的订阅 · {{ subs.list.length }} <b v-if="subs.unread.size">{{ subs.unread.size }} 条更新</b>
		<span>{{ subs.busy.size ? '更新中…' : '添加来源 / 搜播客' }}</span>
	</summary>
	<div class="tools">
		<button v-for="(label, key) in tabs" :key="key" :aria-pressed="mode === key"
			@click="reset(); input = ''; mode = key">{{ label }}</button>
	</div>
	<template v-if="mode !== 'opml'">
		<form @submit.prevent="search">
			<input v-model="input" :maxlength="mode === 'rss' ? 2048 : 100" :aria-label="tabs[mode]"
				:placeholder="mode === 'rss' ? 'https://… 公开订阅地址' : '节目名或关键词，留空看热榜'" @input="reset" />
			<input v-if="hub" v-model="instance" aria-label="RSSHub 实例" placeholder="实例地址 https://…" maxlength="1024" @input="reset" />
			<button :disabled="loading || mode === 'rss' && !input.trim()">{{ mode === 'rss' ? '预览' : input.trim() ? '搜整档' : '看热榜' }}</button>
		</form>
		<p>{{ mode === 'rss' ? '支持公开 HTTPS 或 rsshub:// 路由搭配实例地址。请勿填写私人链接。' : '搜索词会发送至 Apple。关注后更新单集简介，不下载音频。' }}</p>
	</template>
	<template v-else>
		<p>导入前可核对来源，最多 {{ maxSubscriptions }} 个。导出文件含公开地址，未提供 RSS 的播客仅以节目链接保存。</p>
		<div class="tools">
			<button :disabled="loading" @click="transfer(false)">导入 OPML</button>
			<button :disabled="loading || !subs.list.length" @click="transfer(true)">导出 OPML</button>
		</div>
	</template>
	<p v-if="loading">正在读取… <button @click="reset">取消</button></p>
	<p v-if="subs.error || notice" role="status">{{ subs.error || notice }}</p>
	<div v-if="preview" class="preview">
		<strong>{{ preview.entry.name }}</strong>
		<p v-for="item in preview.items.slice(0, 3)" :key="item.url">{{ item.published.slice(0, 10) }} · {{ item.title }}</p>
		<button @click="add">{{ preview.entry.show ? '关注整档' : '确认订阅' }}</button>
	</div>
	<div v-if="batch" class="preview">
		<p>可添加 {{ batch.rows.length }} 个，已跳过重复、无效或超限的 {{ batch.skipped }} 个。</p>
		<div class="scroll"><p v-for="row of batch.rows" :key="row.show || row.url">{{ row.name }} · {{ row.show ? 'Apple ' + row.show : row.url }}</p></div>
		<button :disabled="!batch.rows.length" @click="add">确认导入并联网更新</button>
	</div>
	<div v-if="results.length" class="scroll">
		<button v-for="row in results" :key="row.id" :disabled="loading || subs.list.some(item => item.show === row.id)"
			@click="inspect({name: row.name, show: row.id, url: ''})">{{ row.name }} · {{ row.artist }} ›</button>
	</div>
	<p>在「逛逛」前台按设置更新，默认每 30 分钟一次。</p>
	<div v-if="subs.rows.length" class="tools">
		<select v-if="groups.some(Boolean)" v-model="group" aria-label="筛选分组">
			<option :value="undefined">全部分组</option>
			<option v-for="name in groups" :key="name" :value="name">{{ name || '未分组' }}</option>
		</select>
		<button :disabled="!!subs.busy.size || subs.list.every(entry => entry.paused)" @click="subs.refresh(true)">更新订阅</button>
		<button v-if="subs.unread.size" @click="subs.mark()">清除更新提醒</button>
	</div>
	<div class="scroll">
		<div v-for="(row, index) in filtered" :key="row.id" class="row">
			<button :disabled="!row.state.items.length" @click="back(); emit('browse', row.entry.name)">
				{{ row.entry.name }} <b v-if="row.state.unread.length">+{{ row.state.unread.length }}</b>
				<small>{{ row.entry.group || '未分组' }} · {{ row.entry.paused ? '已暂停' : period(row.entry.minutes) }} · {{ row.loading ? '更新中…' : row.state.error || (row.state.checked ? new Date(row.state.checked).toLocaleString() : '等待更新') }}</small>
			</button>
			<details class="manage">
				<summary>管理</summary>
				<div class="tools">
					<input :value="row.entry.group" aria-label="分组" placeholder="分组名称" list="radio-groups" maxlength="24"
						@change="subs.configure(row.id, {group: ($event.target as HTMLInputElement).value})" />
					<select aria-label="更新频率" :value="row.entry.minutes" @change="subs.configure(row.id, {minutes: Number(($event.target as HTMLSelectElement).value)})">
						<option v-for="n in frequencies" :key="n" :value="n">{{ period(n) }}</option>
					</select>
				</div>
				<div class="tools">
					<button :disabled="index === 0" @click="subs.move(row.id, -1, group)">上移</button>
					<button :disabled="index === filtered.length - 1" @click="subs.move(row.id, 1, group)">下移</button>
					<button @click="subs.configure(row.id, {paused: !row.entry.paused})">{{ row.entry.paused ? '恢复更新' : '暂停更新' }}</button>
					<button @click="remove(row.id)">取消订阅</button>
				</div>
			</details>
		</div>
	</div>
	<datalist id="radio-groups"><option v-for="name in groups.filter(Boolean)" :key="name" :value="name" /></datalist>
</details>
</template>

<style scoped>
.subscriptions { font-size: 13px; overflow-wrap: anywhere; margin-bottom: 8px; }
summary { cursor: pointer; padding: 8px 0; }
summary span { float: right; color: var(--fg-2); }
.tools, form, .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-block: 6px; }
.manage[open] { width: 100%; }
.manage summary { color: var(--px-cyan); padding-inline: 8px; }
select { padding: 8px; max-width: 100%; background: var(--px-panel); color: inherit; border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-ctl); }
input { flex: 1; min-width: 130px; padding: 10px; border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-ctl); background: var(--px-panel); color: inherit; }
p, small { display: block; color: var(--fg-2); line-height: 1.55; margin: 6px 0; }
b { color: var(--px-cyan); }
.scroll { max-height: 38vh; overflow-y: auto; }
.scroll > button, .row > button:first-child { width: 100%; text-align: left; overflow-wrap: anywhere; }
.row > button:first-child { min-width: 100px; flex: 1; }
.preview { border-left: 3px solid var(--px-cyan); padding: 8px 12px; }
</style>

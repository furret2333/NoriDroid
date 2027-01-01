<script setup lang="ts">
import {computed, inject, onBeforeUnmount, onMounted, ref, shallowRef} from "vue"
import {files, inventory, type Item} from "../services/transfer/inventory"
import {checkAudioSize, chooseDocument, pack, unpack, type Entry} from "../services/transfer/archive"
import {catalogName, omittedPrograms} from "../services/transfer/comparison"
import {preview, restore, verifyPreview} from "../services/transfer/restore"
import {checkpoint, withTransfer, type Change, type Recovery} from "../services/transfer/journal"
const busy = inject<() => boolean>("noriTransferBusy", () => false)
const running = ref(false)
const lifetime = new AbortController()
const blocked = () => lifetime.signal.aborted || busy()
onBeforeUnmount(() => {
	lifetime.abort()
	pass.value = ""
})
const rows = shallowRef<Item[]>([])
const selected = ref<string[]>([])
const audio = ref(false)
const catalog = ref(false)
const omissions = ref<string[]>([])
const pass = ref("")
const note = ref("")
const changes = shallowRef<Change[]>([])
const include = ref<string[]>([])
const undo = shallowRef<Recovery>()
const missing = computed(() => {
	const keys = new Set(changes.value.map(item => item.name))
	const absent = Object.entries({...files, focus: "专注记录"}).filter(([name]) => !keys.has(name)).map(([,label]) => label)
	if (![...keys].some(k => k.startsWith("episode."))) absent.push("电台节目与音频")
	if (![...keys].some(k => k.startsWith("radio."))) absent.push("电台偏好与收藏")
	return absent.join("、")
})
const date = ref("")
const key = "data.backup.time.v1"
const last = ref("")
const historyKey = "data.backup.categories.v1"
const exported = ref<Record<string,string>>({})
const summary = computed(() => rows.value.filter(r => selected.value.includes(r.id)).reduce((n,r) => n + (r.size ?? 0),0))
const bytes = (n: number) => n < 1024 ? n + " B" : n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB"
async function work(task: () => Promise<void>) {
	if (running.value) return
	running.value = true
	note.value = ""
	try { await withTransfer(task) }
	catch (e) { note.value = e instanceof Error ? e.message : "操作失败，未完成的项目可稍后重试" }
	finally {
		try { if (!lifetime.signal.aborted) undo.value = await checkpoint() } catch { note.value = "无法访问恢复记录，请检查本机空间" }
		running.value = false
	}
}
function scan() {
	void work(async () => {
		changes.value = []
		rows.value = await inventory()
		selected.value = rows.value.filter(r => r.collect && !r.id.startsWith("episode.")).map(r => r.id)
		last.value = localStorage.getItem(key) || ""
		try {
			const dates = JSON.parse(localStorage.getItem(historyKey) || "{}")
			if (dates && typeof dates === "object") exported.value = dates
		} catch { /* 不影响盘点 */ }
	})
}
function exportData() {
	void work(async () => {
		if (busy()) throw Error("请先处理聊天草稿，并等待当前任务结束")
		if (!pass.value && !confirm("将导出未加密的私人资料。请保存在可信的位置。继续吗？")) return
		const picked = rows.value.filter(r => selected.value.includes(r.id) && r.collect)
		if (audio.value) checkAudioSize(picked.reduce((n,r) => n + (r.audioChars ?? 0), 0), !!pass.value)
		const entries: Entry[] = []
		for (const item of picked) {
			if (blocked()) throw Error("资料正在更新或已离开页面，请稍后重新盘点")
			entries.push(...await item.collect!(audio.value))
		}
		if (blocked()) throw Error("资料正在更新或已离开页面，请稍后重新盘点")
		if (catalog.value) {
			if (rows.value.some(item => item.error && (item.id.startsWith("damaged-") || item.id === "radio"))) throw Error("节目清单不完整，请取消附带清单或重新盘点")
			const list = rows.value.filter(r => r.id.startsWith("episode.")).map(({id,label}) => ({id,label}))
			entries.push({name: catalogName, raw: JSON.stringify(list)})
		}
		const result = await pack(entries, pass.value)
		pass.value = ""
		await chooseDocument(result, lifetime.signal)
		last.value = new Date().toLocaleString()
		for (const item of picked) exported.value[item.id] = last.value
		try {
			localStorage.setItem(key, last.value)
			localStorage.setItem(historyKey, JSON.stringify(exported.value))
		} catch { note.value = "备份文件已写出，本机未能保存导出时间"; return }
		note.value = "已导出 " + entries.length + " 项。建议用「预检备份」重新读取文件，核对清单。"
	})
}
function importData() {
	void work(async () => {
		changes.value = []
		const password = pass.value
		pass.value = ""
		const file = await unpack(await chooseDocument(undefined, lifetime.signal), password)
		if (lifetime.signal.aborted) return
		date.value = new Date(file.date).toLocaleString()
		omissions.value = omittedPrograms(file.rows)
		changes.value = await preview(file.rows)
		include.value = changes.value.filter(c => c.after && !c.conflict).map(c => c.name)
	})
}
function commit(action: "begin" | "resume" | "undo") {
	const steps = changes.value.filter(c => !!c.after && include.value.includes(c.name))
	if (!confirm((action === "undo" ? "回退上次恢复" : "恢复勾选的资料") + "后将重新打开应用页面。请先保存当前工作。继续吗？")) return
	void work(async () => {
		const previous = await checkpoint()
		if (blocked()) throw Error("操作已暂停，请先处理当前任务")
		if (action === "begin" && previous) throw Error("请先处理上次的恢复记录")
		if (action !== "begin" && !previous) throw Error("未找到上次恢复记录")
		if (action === "begin") await verifyPreview(steps)
		await restore(previous ?? {created: Date.now(), steps: steps.map(({details, ...item}) => item), cursor: 0, pending: false, phase: "apply"}, action === "undo", blocked)
		if (!blocked()) location.reload()
		else note.value = "写入已结束，请在完成当前工作后重新打开应用"
	})
}
function clearCache() {
	if (busy() || !confirm("仅清除电台取材缓存并重新加载页面？保留节目、追帖、兴趣、收藏和聊天。")) return
	void work(async () => {
		localStorage.removeItem("radio.feed.v1")
		localStorage.removeItem("radio.feed.v2")
		localStorage.removeItem("radio.subscriptionCache.v1")
		location.reload()
	})
}
function forget() {
	if (confirm("删除本机恢复前副本和进度？已恢复的内容会保留，之后无法通过这里回退。")) void work(async () => { await checkpoint(null) })
}
onMounted(scan)
</script>
<template>
<section class="data-center" aria-label="我的数据">
	<h3>我的数据</h3>
	<p>只复制下载目录会漏掉电台节目、音频、进度、本机追帖。专注记录只统计原生账本。</p>
	<p>最近导出 · {{ last || '本机暂无记录' }}</p>
	<fieldset :disabled="running">
		<button @click="scan">重新盘点</button>
		<button @click="clearCache" :disabled="busy()">清理取材缓存</button>
		<p v-if="busy()">请先处理未发草稿，并等待当前对话、朗读和节目任务结束。</p>
		<article v-if="undo">
			<strong>{{ undo.phase === "done" ? "已完成恢复" : "上次操作中断" }} · 保留 {{ undo.cursor }} / {{ undo.steps.length }} 项</strong>
			<p>{{ new Date(undo.created).toLocaleString() }} · 本机保留未加密的恢复记录和私人资料。核对无误后可删除副本。</p>
			<button v-if="undo.phase === 'apply'" :disabled="busy()" @click="commit('resume')">继续恢复</button>
			<button :disabled="busy()" @click="commit('undo')">{{ undo.phase === "undo" ? "继续回退" : "回退本次恢复" }}</button>
			<button @click="forget">删除恢复前副本</button>
		</article>
		<label v-for="row in rows" :key="row.id" class="data-row">
			<input type="checkbox" v-model="selected" :value="row.id" :disabled="!row.collect">
			<span>{{ row.label }}<small>{{ row.location }} · {{ row.error || (row.count + ' 项 · ' + bytes(row.size ?? 0)) }}</small>
				<small v-if="row.note">{{ row.note }}</small>
				<small v-if="exported[row.id]">上次导出 · {{ exported[row.id] }}</small>
			</span>
		</label>
		<p>模型、音效和背景可在「资源」查看或重下。自定义人设和音色请另存授权原件。备份排除密钥、接口配置、草稿、临时截图、取材缓存和用量账本。</p>
		<label><input type="checkbox" v-model="audio">包含已选节目的离线音频</label>
		<label><input type="checkbox" v-model="catalog">附带旧机全部节目名称和编号，含未勾选的节目，供换机查漏</label>
		<small>仅复制下载目录时没有旧机清单，无法列出具体丢失的作品。</small>
		<label>备份口令（可选，至少 10 字符）<input type="password" v-model="pass" autocomplete="off" placeholder="导出和预检使用同一口令"></label>
		<small>留空将导出明文。口令无法找回。文件过大时请按节目分批。</small>
		<button :disabled="busy() || !selected.length" @click="exportData">导出所选 · 原资料约 {{ bytes(summary) }}</button>
		<button @click="importData">预检备份</button>
		<article v-if="changes.length">
			<strong>备份于 {{ date }}</strong>
			<small v-for="line in omissions" :key="line">{{ line }}</small>
			<p v-if="missing">本份未包含 {{ missing }}。</p>
			<p>勾选后再恢复。聊天与日记保留本机同项，记忆遵循删除记录。接续、专注或同 ID 节目已有内容时跳过。</p>
			<label v-for="change in changes" :key="change.name" class="data-row">
				<input type="checkbox" v-model="include" :value="change.name" :disabled="!change.after">
				<span>{{ change.label }}<small>{{ change.note }}</small>
					<small v-for="(line,index) in change.details" :key="index">{{ line }}</small></span>
			</label>
			<button :disabled="!!undo || busy() || !include.length" @click="commit('begin')">确认恢复 {{ include.length }} 项</button>
			<button @click="changes = []">取消预检</button>
		</article>
	</fieldset>
	<p role="status">{{ running ? "正在处理，请勿关闭此页…" : note }}</p>
</section>
</template>
<style scoped>
.data-center{font-size:14px;line-height:1.55;overflow-wrap:anywhere}
fieldset{min-width:0;padding:0;border:0}
article,.data-row{padding:10px 0;border-top:1px solid var(--ui-line-c-soft)}
label,small{display:block}
small{opacity:.82}
.data-row{display:flex;align-items:flex-start;gap:8px}
input[type=password],button{max-width:100%;margin:6px 5px 6px 0;padding:8px;border-radius:8px;color:inherit;font:inherit;border:1px solid var(--ui-line-c);background:var(--px-panel-2)}
button:disabled{opacity:.55}
[role=status]{color:var(--px-cyan)}
</style>

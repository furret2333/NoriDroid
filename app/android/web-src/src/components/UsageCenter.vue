<script setup lang="ts">
import {computed, onMounted, ref} from "vue"
import {readLedger, readLimits, saveLimits, monthStart, kinds, price, type Attempt, type Rate} from "../services/usage"
const props = defineProps<{task?: string}>()
const available = ref(false)
const prefs = ref(readLimits())
const history = ref<Attempt[]>([])
const range = ref("today")
const plan = ref("")
const info = ref("")
const limit = ref(prefs.value.limit)
const pause = ref(prefs.value.pause)
const rate = ref({currency: "CNY" as Rate["currency"], input: "", output: "", cache: "", characters: "", seconds: ""})
const selected = ref("")
const shown = ref(30)
const visible = computed(() => {
	const since = props.task || range.value === "month" ? 0 : new Date().setHours(0,0,0,0)
	return history.value.filter(row => row.started >= since && (!selected.value || row.task === selected.value))
})
const billingKey = (row: Pick<Attempt, "plan" | "site">) => JSON.stringify([row.plan, row.site])
const label = (row: Pick<Attempt, "plan" | "site">) =>
	row.plan + (row.site ? " · 站点 " + row.site : " · 旧记录，站点未知")
const plans = computed(() => new Map([...history.value.filter(row => row.kind !== "feed"), ...prefs.value.rates]
	.map(row => [billingKey(row), row])))
const chosen = computed(() => plans.value.get(plan.value))
const used = computed(() => history.value.filter(row => !["speech", "feed"].includes(row.kind)).length)
const summary = computed(() => Object.entries(kinds).map(([id, label]) => {
	const rows = visible.value.filter(r => r.kind === id)
	return {id, label, count: rows.length, failed: rows.filter(r => r.state !== "done").length}
}).filter(item => item.count))
const totals = computed(() => {
	const sums = new Map<string, number>()
	let unknown = 0
	for (const row of visible.value) {
		if (row.kind === "feed") continue
		const charge = price(row, prefs.value.rates)
		if (charge) sums.set(charge.currency, (sums.get(charge.currency) ?? 0) + charge.cost)
		else unknown++
	}
	return {sums, unknown}
})
function refresh() {
	try {
		const {attempts, incomplete} = readLedger(monthStart(), props.task)
		available.value = !incomplete || !!attempts.length
		history.value = attempts
		if (!chosen.value) plan.value = plans.value.keys().next().value ?? ""
		info.value = incomplete ? "本次账本有读写失败，数量可能不完整。" : ""
	} catch {
		history.value = []
		available.value = false
		info.value = "无法读取本机账本，请在新版 Android 主窗口重试。"
	}
}
function save(addRate: boolean) {
	try {
		const rates = [...prefs.value.rates]
		if (addRate) {
			if (!chosen.value?.site) throw Error("请选择已有站点记录的模型")
			const item: Rate = {from: Date.now(), plan: chosen.value.plan, site: chosen.value.site, currency: rate.value.currency}
			for (const key of ["input", "output", "cache", "characters", "seconds"] as const) {
				const value = String(rate.value[key]).trim()
				if (value === "") continue
				if (!Number.isFinite(+value) || +value < 0) throw Error("单价需为非负数")
				item[key] = +value
			}
			rates.unshift(item)
		}
		const settings = {limit: Number(limit.value), pause: pause.value, rates}
		saveLimits(settings)
		prefs.value = settings
		info.value = addRate ? "新单价仅用于此后的请求" : "提醒设置已保存"
	} catch (e) { info.value = e instanceof Error ? e.message : "无法保存" }
}
const state = {done: "完成", cancelled: "取消", failed: "失败", unknown: "结果未知"}
const tasks = computed(() => [...new Set(history.value.map(row => row.task))])
onMounted(refresh)
</script>
<template>
<section class="usage" aria-label="API 用量">
	<header><strong>{{ task ? "本期制作 · 本机记录" : "用量" }}</strong><select v-if="!task" v-model="range" @change="selected = ''" aria-label="统计时间"><option value="today">今天</option><option value="month">本月</option></select><button @click="refresh">刷新</button></header>
	<p role="status">{{ info }}</p>
	<p v-if="available && !task">本月文字与视觉请求 {{ used }} 次。{{ prefs.limit && used >= prefs.limit ? "已达到提醒次数" : "" }}</p>
	<p v-if="available && !visible.length">没有找到对应的本机记录。</p>
	<div v-for="group in summary" :key="group.id" class="row">{{ group.label }} · {{ group.count }} 次 <span v-if="group.failed">{{ group.failed }} 次未确认完成</span></div>
	<p v-for="[currency, amount] in totals.sums" :key="currency">费用估算 {{ currency }} {{ amount.toFixed(5) }}</p>
	<small v-if="available && visible.length">未计价 {{ totals.unknown }} 次。仅计算已知部分，余额以服务商为准。取材流量按已读取内容计。</small>
	<details v-if="!task"><summary>每月提醒与自动任务</summary>
		<label>文字和视觉请求次数（0 关闭）<input type="number" min="0" v-model="limit"></label>
		<label><input type="checkbox" v-model="pause">达到后暂停自动日记、记忆提取与整理，手动请求可用</label>
		<button @click="save(false)">保存提醒</button>
	</details>
	<details v-if="!task"><summary>维护服务单价</summary>
		<select v-model="plan" aria-label="计费项目"><option v-for="[key,item] in plans" :key="key" :value="key">{{ label(item) }}</option></select>
		<select v-model="rate.currency" aria-label="币种"><option>CNY</option><option>USD</option></select>
		<p>同一模型按站点分别计价。旧记录沿用当时单价，不推测站点。未知项请留空，未填缓存价时按输入价。语音秒数可用时优先按秒。</p>
		<label>输入 / 百万 token<input v-model="rate.input" inputmode="decimal"></label>
		<label>输出 / 百万 token<input v-model="rate.output" inputmode="decimal"></label>
		<label>缓存 / 百万 token<input v-model="rate.cache" inputmode="decimal"></label>
		<label>语音 / 千字<input v-model="rate.characters" inputmode="decimal"></label>
		<label>语音 / 秒<input v-model="rate.seconds" inputmode="decimal"></label>
		<button :disabled="!chosen?.site" @click="save(true)">从现在应用单价</button>
		<p v-for="item in prefs.rates.filter(r => billingKey(r) === plan)" :key="item.from">{{ new Date(item.from).toLocaleString() }} · {{ item.currency }} · 输入 {{ item.input ?? '—' }} / 输出 {{ item.output ?? '—' }} / 缓存 {{ item.cache ?? '—' }} / 千字 {{ item.characters ?? '—' }} / 秒 {{ item.seconds ?? '—' }}</p>
	</details>
	<details><summary>操作与请求明细</summary>
		<button v-if="selected" @click="selected = ''">显示全部任务</button>
		<article v-for="row in visible.slice(0,shown)" :key="row.id">
			<button v-if="!task" @click="selected = row.task">任务 {{ tasks.indexOf(row.task) + 1 }}</button> #{{ row.id }} · {{ new Date(row.started).toLocaleString() }} · {{ state[row.state] }}
			<div>{{ kinds[row.kind] }} · {{ row.kind === 'feed' ? row.plan : label(row) }}</div>
			<small v-if="row.kind !== 'feed' && !price(row, prefs.rates)">费用未知</small>
			<small v-if="row.kind === 'feed'">{{ row.bytes ?? '未知' }} 字节</small>
			<small v-else-if="row.kind === 'speech'">{{ row.chars ?? '未知' }} 字 · {{ row.seconds ?? '未知' }} 秒</small>
			<small v-else>输入 {{ row.input ?? '未知' }} · 输出 {{ row.output ?? '未知' }} · 缓存 {{ row.cached ?? '未知' }}</small>
		</article>
		<button v-if="shown < visible.length" @click="shown += 30">查看更多</button>
	</details>
</section>
</template>
<style scoped>
.usage{overflow-wrap:anywhere;font-size:14px;line-height:1.55}
header,.row,label{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
article,details,.row{border-top:1px solid var(--ui-line-c-soft);padding:10px 0}
summary{cursor:pointer;color:var(--px-cyan)}
input:not([type=checkbox]){width:7em}
input,button,select{margin:4px 0;font:inherit;max-width:100%;padding:6px;border:1px solid var(--ui-line-c);border-radius:8px;color:inherit;background:var(--px-panel)}
</style>

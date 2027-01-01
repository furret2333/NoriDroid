export type RequestKind = "chat" | "touch" | "recall" | "memory" | "diary" | "radio" | "vision"
export type Task = {kind: RequestKind; task?: string; automatic?: boolean}
// Operation IDs are random and independent of prompts, message IDs and credentials.
export const newUsageTask = () => globalThis.crypto?.randomUUID?.() ??
	"task-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)
type Ledger = {
	readUsage(since: number, beforeId: number): string
	readTaskUsage(task: string, beforeId: number): string
	labelRequest(kind: string, task: string): void
}
const native = () => (window as unknown as {NoriChat?: Partial<Ledger>}).NoriChat
export const kinds = {chat: "聊天", touch: "触摸", recall: "召回", memory: "提取与整理", diary: "日记",
	radio: "电台", vision: "看这里", speech: "语音", feed: "取材"} as const
export type Attempt = {
	id: number; started: number; task: string; kind: keyof typeof kinds; plan: string; site?: string
	state: "done" | "failed" | "cancelled" | "unknown"; input?: number; output?: number
	cached?: number; chars?: number; bytes?: number; seconds?: number
}
export interface Rate {
	from: number; plan: string; site?: string; currency: "CNY" | "USD"
	input?: number; output?: number; cache?: number; characters?: number; seconds?: number
}
const preferenceKey = "usage.preferences.v1"
export const readLimits = (): {limit: number; pause: boolean; rates: Rate[]} => {
	try {
		const raw = JSON.parse(localStorage.getItem(preferenceKey) || "{}")
		if (Number.isSafeInteger(raw.limit) && raw.limit >= 0 && Array.isArray(raw.rates)) {
			const rates: Rate[] = raw.rates.filter((rate: Rate) => rate && typeof rate.plan === "string" &&
				(rate.site === undefined || /^[a-f0-9]{20}$/.test(rate.site)) &&
				["CNY", "USD"].includes(rate.currency) && Number.isSafeInteger(rate.from) &&
				[rate.input, rate.output, rate.cache, rate.characters, rate.seconds].every(n => n === undefined || (Number.isFinite(n) && n >= 0)))
			return {limit: raw.limit, pause: raw.pause === true, rates: rates.sort((a,b) => b.from - a.from)}
		}
	} catch { /* 按默认不设限 */ }
	return {limit: 0, pause: false, rates: []}
}
export const saveLimits = (limits: ReturnType<typeof readLimits>) => {
	if (!Number.isSafeInteger(limits.limit) || limits.limit < 0) throw Error("请输入非负整数")
	localStorage.setItem(preferenceKey, JSON.stringify(limits))
}
export function monthStart() {
	const now = new Date()
	return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
}
export function readLedger(since: number, task?: string) {
	const service = native()
	if (!service?.readUsage || (task && !service.readTaskUsage)) throw Error("当前环境没有 Android 用量账本")
	const attempts: Attempt[] = []
	let before = 0, incomplete = false
	for (;;) {
		const batch = JSON.parse(task ? service.readTaskUsage!(task, before) : service.readUsage(since, before)) as {rows: Attempt[]; incomplete: boolean}
		incomplete ||= batch.incomplete
		attempts.push(...batch.rows)
		if (batch.rows.length < 300) break
		const next = batch.rows[batch.rows.length - 1].id
		if (!next || (before && next >= before)) throw Error("用量分页异常，请稍后刷新")
		before = next
	}
	return {attempts, incomplete}
}
export function price(row: Attempt, rates: Rate[]) {
	const rate = rates.find(r => r.plan === row.plan && r.site === row.site && r.from <= row.started)
	if (!rate || row.kind === "feed" || row.state !== "done") return
	if (row.kind === "speech") {
		if (rate.seconds != null && row.seconds != null) return {currency: rate.currency, cost: rate.seconds * row.seconds}
		if (rate.characters == null || row.chars == null) return
		return {currency: rate.currency, cost: rate.characters * row.chars / 1000}
	}
	if (row.input == null || row.output == null || rate.input == null || rate.output == null) return
	if (rate.cache != null && row.cached == null && rate.cache !== rate.input) return
	const hit = Math.min(row.cached ?? 0, row.input)
	return {currency: rate.currency, cost: ((row.input - hit) * rate.input + hit * (rate.cache ?? rate.input) + row.output * rate.output) / 1e6}
}

// The WebView bridge synchronously consumes the label when the subsequent request is enqueued.
export function labelRequest(task: Task | undefined, image: boolean) {
	const service = native()
	if (!service?.labelRequest) return
	const {limit, pause} = readLimits()
	if (limit && (task?.automatic || !document.hidden)) {
		try {
			const raw = (service as {monthCount?(since: number): number}).monthCount?.(monthStart())
			if (raw != null && raw >= limit) {
				window.dispatchEvent(new Event("nori-usage-limit"))
				if (pause && task?.automatic) throw new RangeError("本月已达到提醒次数，自动任务暂停")
			}
		} catch (e) { if (e instanceof RangeError) throw e }
	}
	service.labelRequest(image ? "vision" : task?.kind ?? "chat", task?.task ?? "")
}

/**
 * Ambient 主动搭话 (v1, 参考 NoriOS ambient.trigger 的节奏控制):
 * - 安静间隔: 距主人最近一次互动超过 QUIET_MS 才可能开口
 * - 冷却: 两次主动搭话之间至少间隔 COOLDOWN_MS
 * - 会话预算: 每次 App 会话最多 BUDGET 条, 防话痨
 * - 台词: 本地语料轮换 (零 token); 目标关怀到期时优先用关怀台词
 * - 展示: 头顶气泡 (showAiBubble), 不写聊天历史、不打断
 * 触发由调用方 (App.vue 定时器) 驱动 tick(); 界面状态闸门也由调用方提供.
 */
import {bucketOf, habitProfile} from "./habit"

const QUIET_MS = 4 * 60_000
const COOLDOWN_MS = 10 * 60_000
const BUDGET = 3

const CORPUS = [
	"你忙你的，我在旁边看看书。",
	"我把书往旁边挪了挪，桌上还有位置。",
	"刚才读到鲸的那一页了。",
	"我很喜欢纸张翻过时的声音。",
	"这会儿很适合发一小会儿呆。",
	"灯光落在书页上，暖暖的。",
]

let lastInteraction = Date.now()
let lastSpoke = 0
let spoken = 0
let enabled = true
let timer: ReturnType<typeof setInterval> | null = null
type AmbientGoal = {line: string; onShown: () => void}
let speakFn: ((line: string) => Promise<boolean>) | null = null
let goalFn: (() => AmbientGoal | null) | null = null
let idleFn: (() => boolean) | null = null
let corpusIdx = Math.floor(Math.random() * CORPUS.length)

export const setAmbientEnabled = (on: boolean): void => {
	enabled = on
}

/** 主人互动喂点 (点击/发送时调用, 重置安静计时) */
export const ambientTouch = (): void => {
	lastInteraction = Date.now()
}

/**
 * 启动调度 (App 挂载时调用一次).
 * @param speak 展示一条主动搭话 (调用方决定呈现方式)
 * @param goalLine 目标关怀台词 (自身带 3 天闸门; 返回 null 表示本次没有)
 * @param idleAllowed 界面状态闸门 (主界面空闲/无流式/聊天未展开等)
 */
export const startAmbient = (opts: {
	speak: (line: string) => Promise<boolean>
	goalLine: () => AmbientGoal | null
	idleAllowed: () => boolean
}): void => {
	speakFn = opts.speak
	goalFn = opts.goalLine
	idleFn = opts.idleAllowed
	if (timer) return
	timer = setInterval(tick, 30_000)
}

export const stopAmbient = (): void => {
	if (timer) {
		clearInterval(timer)
		timer = null
	}
}

const tick = (): void => {
	if (!enabled || !speakFn) return
	if (document.hidden) return
	const now = Date.now()
	// 习惯自适应 (v2): 活跃时段缩短安静间隔 (更愿陪伴), 低谷拉长, 概率极低 (睡眠/工作) 完全静默
	let quiet = QUIET_MS
	const prof = habitProfile()
	if (prof) {
		const pb = prof.prob[bucketOf(Date.now())]
		if (pb < 0.05) return
		quiet = prof.nowActive ? QUIET_MS * 0.5 : QUIET_MS * 2.5
	}
	if (now - lastInteraction < quiet) return
	if (now - lastSpoke < COOLDOWN_MS) return
	if (spoken >= BUDGET) return
	if (idleFn && !idleFn()) return
	let goal: AmbientGoal | null = null
	try {
		goal = goalFn?.() ?? null
	} catch { /* 忽略 */ }
	const selected = goal
	const next = (corpusIdx + 1) % CORPUS.length
	const session = timer
	void speakFn(selected?.line ?? CORPUS[next]).then(shown => {
		if (!shown || !session || timer !== session) return
		lastSpoke = Date.now()
		spoken += 1
		if (selected) selected.onShown()
		else corpusIdx = next
	}).catch(() => {})
}

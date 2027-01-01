<script setup lang="ts">
/**
 * 悬浮窗聊天气泡 (FloatBubbleActivity 承载): 输入 + 回复 + TTS + 记忆.
 * 顶部标题栏拖动，锁定/关闭各自独立；原生处理拖动和等比缩放。
 * 回复区可滚动，输入行固定在底部，只有输入框接受输入焦点。
 * 记忆/总结: 与主 App 共用同一份 chat.json / memory 库 —— 剥离表情标记、
 * 追加历史、写长期记忆、生成历史总结, 悬浮窗对话与主 App 无缝衔接.
 */
import {newUsageTask} from "../services/usage"
import {memoryChatOptions, selectRecallWithinBudget} from "../services/memory/context"
import {nextTick, onBeforeUnmount, onMounted, ref, watch} from "vue"
import {useReplyReveal} from "../composables/useReplyReveal"
import {useAudioRoute} from "../composables/useAudioRoute"
import {useGoalCareDisplay} from "../composables/useGoalCareDisplay"
import {
	loadSettings, sendChat, sendChatStream, loadChat, persistChat, flushChatPersist,
	createChatMessage, getChatPersistError,
	type ChatMsg, type Settings, personaPrompt,
} from "../services/chat"
import {parseMarkerDelta} from "../services/chat/markers"
import {guardTurn, useChatControls} from "../composables/useChatControls"
import {useComposerHeight} from "../composables/useComposerHeight"
import {useBubbleQueue, type BubbleTurn} from "../composables/useBubbleQueue"
import {readSilence, stylePrompt, styleNames} from "../services/chat/replyStyle"
import {quotePrompt, rephraseReply, type ChatQuote} from "../services/chat/replySource"
import {createReplyRecall} from "../services/memory/replyRecall"
import ChatControls from "../components/ChatControls.vue"
import BubbleLook from "./BubbleLook.vue"
import type {LookBridge} from "../services/look"
import BubbleReplyMenu from "./BubbleReplyMenu.vue"
import {createReplyMetadataFilter, stripInternalPromptMetadata} from "../services/chat/replyMetadata"
import {
	flushMemoryPersist,
	contextHistory,
	shouldSkipLlmExtract, setDiagEnabled,
} from "../services/memory"
import {resumeChatMemoryWork} from "../services/chat/memoryWork"
import {organizeChatHistory} from "../services/chat/organizeHistory"
import {
	beginSpeakSession, speakAppend, endSpeakSession, isTtsReady, onSpeakingChange,
	stop as stopTts,
} from "../services/tts"
import {splitSpeechText} from "../services/tts"

const draft = ref("")
const QUICK_STARTERS = ["陪我专心一会", "帮我记一下：", "总结一下今天", "给我一点鼓励"] as const
const pickStarter = (text: string) => {
	if (busy.value) return
	draft.value = text
	void nextTick(() => inputEl.value?.focus())
}
const replyText = ref("")
const replyId = ref<string>()
const replyStatus = ref("")
const followReply = ref(true)
const busy = ref(false)
const typing = ref(false)
const bubbleW = ref(82)
/** 语义召回预算 (ms): 与主 App 同策略 */
const RECALL_BUDGET_MS = 1200
/** 生成中的取消控制器 (停止按钮用) */
let activeAbort: AbortController | null = null
const stopGenerate = (): void => {
	if (activeAbort) {
		goalCareDisplay.clear()
		activeAbort.abort()
		activeAbort = null
	}
	stopTts()
}
/** "记住了"迷你提示 (回复区下方, 自动消失) */
const memTip = ref("")
let memTipTimer: ReturnType<typeof setTimeout> | null = null
const showMemTip = (t: string) => {
	memTip.value = t
	if (memTipTimer) clearTimeout(memTipTimer)
	memTipTimer = setTimeout(() => { memTip.value = "" }, 2600)
}
/** 锁定只固定位置与大小，输入、发送和关闭仍可操作。 */
const locked = ref(false)
const inputEl = ref<HTMLTextAreaElement | null>(null)
useComposerHeight(inputEl, draft)
const replyEl = ref<HTMLDivElement | null>(null)
const goalCareDisplay = useGoalCareDisplay(replyEl)
const handleEl = ref<HTMLDivElement | null>(null)

type BubbleBridge = {
	closeFloatBubble?: () => void
	playFloatMarker?: (emotion: string, motion: string) => void
	playFloatByText?: (text: string) => void
}
type BubbleWindowBridge = {
	setLookPanel?: (show: boolean) => void
	setHandleRect?: (l: number, t: number, r: number, b: number) => void
	setLocked?: (l: boolean) => void
	isLocked?: () => boolean
}
const bubbleBridge = () => (window as unknown as {NoriChat?: BubbleBridge}).NoriChat
const winBridge = () => (window as unknown as {BubbleWindow?: BubbleWindowBridge}).BubbleWindow
const tools = useChatControls(draft, "float", stopGenerate, () => bubbleBridge()?.playFloatByText?.("点点头"))
const {interrupted: audioInterrupted, blocked: audioBlocked, resume: resumeAudio} = useAudioRoute({
	audible: () => typing.value,
	pending: () => busy.value,
	silent: () => tools.silent,
})
const more = ref(false)
const replyRecall = createReplyRecall()
const completed = ref<ChatMsg>()
const saveWarning = ref("")
const retrySave = () => { saveWarning.value = flushChatPersist() ? "" : getChatPersistError() || "回复尚未保存。" }
const {send, enter, cancel, pending, drain, recallContinuation, close} = useBubbleQueue(draft, tools, busy, runTurn, showMemTip)
const rephrase = async (quote: ChatQuote) => {
	if (busy.value) return
	const turn = tools.capture("", false)
	if (tools.localOnly(turn)) return
	const ac = new AbortController()
	activeAbort = ac
	busy.value = true
	stopTts()
	try {
		tools.consume(turn, false)
		completed.value = await rephraseReply(quote, turn.style, loadSettings(), ac.signal)
		scrollReplyBottom()
	} catch (error) {
		if (!ac.signal.aborted) tools.error = (error as Error).message
	} finally {
		if (activeAbort === ac) activeAbort = null
		busy.value = false
		void drain()
	}
}
let hold: ReturnType<typeof setTimeout> | undefined
const endHold = () => clearTimeout(hold)
const startHold = () => {
	endHold()
	if (completed.value && !busy.value) hold = setTimeout(() => { more.value = true }, 550)
}
const chatBridge = window as Window & {__noriChatBack?: () => boolean}
const hidden = ref(document.hidden)
const syncPrivacy = () => {
	hidden.value = document.hidden || window.__noriAppPaused === true
	if (hidden.value) { more.value = false; tools.menu = ""; stopTts() }
}
const vision = ref<"once" | "live">()
const lookBridge = () => (window as Window & {NoriLook?: LookBridge}).NoriLook
const exitLook = () => {
	vision.value = undefined
	winBridge()?.setLookPanel?.(false)
}
const back = () => {
	if (vision.value) { exitLook(); return true }
	if (more.value) { more.value = false; return true }
	if (tools.menu) { tools.menu = ""; return true }
	return false
}

/** 上报把手区域 (转成物理像素, 与原生 rawX/rawY 同一单位; 相对窗口左上角) */
const reportHandleRect = () => {
	try {
		const el = handleEl.value
		if (!el) return
		const r = el.getBoundingClientRect()
		const dpr = window.devicePixelRatio || 1
		winBridge()?.setHandleRect?.(
			Math.round(r.left * dpr), Math.round(r.top * dpr),
			Math.round(r.right * dpr), Math.round(r.bottom * dpr)
		)
	} catch { /* 忽略 */ }
}

const toggleLocked = () => {
	locked.value = !locked.value
	winBridge()?.setLocked?.(locked.value)
}

const scrollReplyBottom = (): void => {
	nextTick(() => {
		const el = replyEl.value
		if (el && followReply.value) el.scrollTop = el.scrollHeight
	})
}
const onReplyScroll = (event: Event): void => {
	const el = event.currentTarget as HTMLElement
	followReply.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
}
const visibleReply = useReplyReveal(() => replyText.value, () => busy.value && !replyStatus.value)
watch([visibleReply, replyStatus], scrollReplyBottom)

/** 窗口缩放后把手位置会变 → 重新上报 (具名 + onBeforeUnmount 解绑:
 *  原先用匿名箭头函数, 无法移除, 每次挂载都累积一个监听器) */
let handleTimer: ReturnType<typeof setTimeout> | undefined
const onWinResize = (): void => {
	clearTimeout(handleTimer)
	handleTimer = setTimeout(reportHandleRect, 100)
}

const openVision = (once: boolean) => {
	if (vision.value) return
	if (busy.value || pending.value.length) return showMemTip("等当前消息发完再一起看吧")
	if (readSilence() || tools.current === "quiet") return showMemTip("请先退出安静模式")
	more.value = false
	tools.menu = ""
	stopTts()
	inputEl.value?.blur()
	vision.value = once ? "once" : "live"
	winBridge()?.setLookPanel?.(true)
}
const openMainPanel = (event: Event) => {
	const look = lookBridge()
	if (event.type === "nori-open-look" && look) return openVision(look.opened())
	const bridge = (window as unknown as {NoriChat?: {openMainPanel?(target: string): void}}).NoriChat
	bridge?.openMainPanel?.(event.type === "nori-open-look" ? "look" : "radio")
}
onMounted(() => {
	chatBridge.__noriChatBack = back
	document.addEventListener("visibilitychange", syncPrivacy)
	window.addEventListener("nori-app-pause", syncPrivacy)
	window.addEventListener("nori-app-resume", syncPrivacy)
	window.addEventListener("nori-open-look", openMainPanel)
	if (lookBridge()?.opened()) openVision(true)
	window.addEventListener("nori-open-radio-quote", openMainPanel)
	// 气泡宽度: 读主 App 设置 (回复文字最大宽度)
	try {
		const s = loadSettings()
		bubbleW.value = Number(s.floatBubbleW) || 82
		// 记忆诊断日志 (P1): 悬浮窗里也会整理历史, 开关要跟主界面一致
		setDiagEnabled(s.memoryDiagnostics === true)
	} catch { /* 忽略 */ }
	// TTS 状态 (显示正在朗读)
	onSpeakingChange((p) => { typing.value = p })
	// 上报把手区域: 等布局稳定后 (原生据此识别拖动起点)
	locked.value = winBridge()?.isLocked?.() ?? false
	nextTick(reportHandleRect)
	onWinResize()
	window.addEventListener("resize", onWinResize)
	window.addEventListener("nori-app-resume", resumeMemoryJobs)
	resumeMemoryJobs()
})

/** 关闭气泡 (Activity) */
const closeBubble = () => {
	if (!close()) return
	if (vision.value) exitLook()
	goalCareDisplay.clear()
	stopGenerate()
	flushChatPersist()
	try {
		bubbleBridge()?.closeFloatBubble?.()
	} catch { /* 忽略 */ }
}

/** 发送并流式对话 (与主 App 同库: 剥离标记、写记忆、生成总结、保存历史) */
const resumeMemoryJobs = (): void => {
	void resumeChatMemoryWork(loadSettings, (source, purpose, results) => {
		if (`${source.id}:reply` === replyId.value) {
			showMemTip((purpose === "goal" ? "已记下目标的结果：" : "记住了：") + results.join("、"))
		}
	})
}
async function runTurn(item: BubbleTurn): Promise<void> {
	const {turn, message: userMessage} = item
	const text = userMessage.content
	const s = loadSettings()
	busy.value = true
	completed.value = undefined
	more.value = false
	// 朗读打断: 消息真正发出时才停朗读 (打字不打断); stop 后排队的句子不会复活
	stopTts()
	// 本地取消 (停止按钮用): 即使原生桥丢弃过期回包也能正常结束
	const ac = new AbortController()
	activeAbort = ac
	goalCareDisplay.clear()
	const task = newUsageTask()
	const currentReplyId = `${userMessage.id}:reply`
	replyId.value = currentReplyId
	followReply.value = true
	replyStatus.value = ""
	replyText.value = ""
	try {
		// 共享历史: 主 App 与悬浮窗同一份 chat.json, 悬浮窗对话也进历史/总结。
		// P5: 原文窗口 = 近端 20 条 + 一整个待总结批次 (空窗清零), 与主界面同一规则
		const excluded = new Set([userMessage.id, ...pending.value.map(next => next.message.id)])
		const history = contextHistory(loadChat(false).filter(m => !excluded.has(m.id)))
		// 记忆系统: 召回长期记忆 + 历史总结, 注入上下文 (smartRecall 开 → LLM 语义召回).
		// 语义召回超时走关键词兜底，并取消辅助请求。
		const selection = await selectRecallWithinBudget(text, s.smartRecall && !shouldSkipLlmExtract(text) ? async (prompt, signal, memoryToken) => {
			const r = await sendChat(s.baseUrl, s.apiKey, s.model, [{role: "system", content: prompt} as ChatMsg], false,
				{signal, memoryDispatchToken: () => memoryToken, usage: {kind: "recall", task}})
			if (!r.ok) throw new Error(r.message ?? "召回失败")
			return r.content ?? ""
		} : null, RECALL_BUDGET_MS, ac.signal, history)
		if (ac.signal.aborted) return
		const context: ChatMsg[] = []
		const personaText = personaPrompt()
		if (personaText) context.push({role: "system", content: personaText} as ChatMsg)
		context.push({role: "system", content: stylePrompt(turn.style), ts: 0})
		// 当前时间由共用发送层刷新，避免排队等待后仍使用旧时间。
		const payload: ChatMsg[] = [...context, ...history, userMessage]

		const ttsOn = turn.style.speech && !audioBlocked() && !readSilence() && isTtsReady(s) && beginSpeakSession(s, task)

		// 剥离隐藏的【表情:xxx】【动作:xxx】标记 (标记不显示、不朗读、不写记忆)
		const markerBuf = {value: ""}
		const metadataFilter = createReplyMetadataFilter()
		let reply = ""
		let receivedDelta = false
		let pendingSpeech = ""
		let streamOk = false
		// 本次会话是否收到过表演标记 (有 → 已驱动; 无 → 回复完成后正文关键词兜底)
		let markerSeen = false
		const flushSpeech = () => {
			if (!ttsOn || !pendingSpeech) return
			const {sentences, rest} = splitSpeechText(pendingSpeech)
			for (const p of sentences) if (p.trim()) speakAppend(s, p.trim())
			pendingSpeech = rest
		}

		// 传输终态由服务自己给出; UI 回调只负责显示 (抛错不影响等待与队列释放)
		await sendChatStream(s.baseUrl, s.apiKey, s.model, payload, {
				onDelta: (delta) => {
					if (delta === "null") return
					receivedDelta = true
					const {clean, emotion, motion} = parseMarkerDelta(delta, markerBuf)
					const safeClean = metadataFilter.push(clean)
					reply += safeClean
					pendingSpeech += safeClean
					flushSpeech()
					// 标记驱动悬浮窗 Nori 表演 (与主 App 同规则映射)
					if (emotion || motion) {
						markerSeen = true
						try { bubbleBridge()?.playFloatMarker?.(emotion ?? "", motion ?? "") } catch { /* 忽略 */ }
					}
					replyText.value = reply
				},
				onDone: (content) => {
					streamOk = true
					// content 是含标记的全文: 若流式累积为空 (非流式回退), 整体剥离一次
					if (content && !receivedDelta) {
						const fresh = {value: ""}
						const {clean, emotion, motion} = parseMarkerDelta(content, fresh)
						reply = stripInternalPromptMetadata(clean).trim()
						pendingSpeech = reply
						if (emotion || motion) {
							markerSeen = true
							try { bubbleBridge()?.playFloatMarker?.(emotion ?? "", motion ?? "") } catch { /* 忽略 */ }
						}
					} else {
						const tail = metadataFilter.finish()
						reply += tail
						pendingSpeech += tail
					}
					if (ttsOn) {
						flushSpeech()
						if (pendingSpeech.trim()) speakAppend(s, pendingSpeech)
						endSpeakSession()
					}
					markerBuf.value = ""
					replyText.value = reply
				},
				onError: (msg) => {
					goalCareDisplay.clear()
					if (ttsOn) endSpeakSession()
					const stopped = ac.signal.aborted || msg === "已停止"
					if (reply.trim()) {
						replyText.value = reply
						replyStatus.value = stopped ? "已停止" : "连接中断"
					} else replyText.value = stopped ? "已停止" : `⚠ ${msg}`
				},
			}, s.deepseekThinking, ac.signal, {...guardTurn(memoryChatOptions(selection, payload, s.timeAware !== false,
				turn.quote ? () => quotePrompt(turn.quote!) : undefined, !turn.quote, receipt => goalCareDisplay.track(currentReplyId, receipt),
				ids => replyRecall.track(currentReplyId, selection, ids), turn.style.questions), turn, () => {
					if (!cancel(item)) pending.value.unshift(item)
				}), usage: {kind: "chat", task}})

		// 表演兜底: 全程没收到标记 → 用正文关键词驱动 (与主 App triggerEmotion/pickMotionByKeyword 一致)
		if (streamOk && reply.trim() && !markerSeen) {
			try { bubbleBridge()?.playFloatByText?.(reply) } catch { /* 忽略 */ }
		}

		// User submission was committed before recall/transport; cancellation cannot erase it.
		if (reply.trim() && (streamOk || replyStatus.value)) {
			const all = loadChat()
			const response = {...createChatMessage("assistant", reply), id: currentReplyId}
			if (!streamOk) response.replyStatus = replyStatus.value === "已停止" ? "stopped" : "interrupted"
			all.push(response)
			persistChat(all)
			retrySave()
			if (streamOk) completed.value = response
		}
	} catch (e: any) {
		replyText.value = `⚠ ${e?.message ?? String(e)}`
	} finally {
		if (activeAbort === ac) activeAbort = null
		busy.value = false
		resumeMemoryJobs()
		void organizeChatHistory(loadSettings, () => !busy.value && !pending.value.length)
			.catch(e => console.error("[mem] 悬浮窗后台整理失败", e))
	}
}

/** 关闭对话框前 flush 未落盘的聊天历史 + 记忆 (防丢最后一次写入) */
onBeforeUnmount(async () => {
	endHold()
	document.removeEventListener("visibilitychange", syncPrivacy)
	window.removeEventListener("nori-app-pause", syncPrivacy)
	window.removeEventListener("nori-app-resume", syncPrivacy)
	if (chatBridge.__noriChatBack === back) delete chatBridge.__noriChatBack
	window.removeEventListener("nori-open-look", openMainPanel)
	window.removeEventListener("nori-open-radio-quote", openMainPanel)
	stopGenerate()
	window.removeEventListener("nori-app-resume", resumeMemoryJobs)
	window.removeEventListener("resize", onWinResize)
	clearTimeout(handleTimer)
	if (memTipTimer) clearTimeout(memTipTimer)
	flushChatPersist()
	await flushMemoryPersist()
})
</script>

<template>
	<!-- 标题栏、可滚动回复、固定输入行。 -->
	<div class="bubble-root">
		<div class="bubble-panel" :class="{concealed: hidden}" :aria-busy="busy" @keydown.esc="back">
			<div class="bubble-toolbar">
				<div ref="handleEl" class="bubble-handle" :class="{ locked }" @click.stop.prevent>≡ <span>Nori</span></div>
				<button v-if="!vision" class="bubble-options" type="button" aria-label="更多聊天工具" :aria-expanded="more" @click="tools.menu = ''; more = !more">•••</button>
				<button class="bubble-lock" :class="{ locked }" :aria-pressed="locked" :aria-label="locked ? '解锁聊天窗口' : '锁定聊天窗口'" :title="locked ? '解锁聊天窗口' : '锁定聊天窗口'" @click.stop="toggleLocked">
					<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
						<rect x="5" y="10" width="14" height="11" rx="2" />
						<path :d="locked ? 'M8 10V7a4 4 0 0 1 8 0v3' : 'M8 10V7a4 4 0 0 1 7.5-2'" />
					</svg>
				</button>
				<button class="bubble-close" aria-label="关闭聊天窗口" title="关闭聊天窗口" @click.stop="closeBubble">
					<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" /></svg>
				</button>
			</div>
			<BubbleLook v-if="vision" :mode="vision" :bridge="lookBridge()!" @close="exitLook"
				@respond="bubbleBridge()?.playFloatByText?.($event)" />
			<template v-else>
			<!-- 回复区常驻占位 (flex:1): 保证输入行永远在底部, 不被悬浮窗遮挡 -->
			<div ref="replyEl" class="bubble-reply" @scroll.passive="onReplyScroll">
				<div v-if="!replyText && !typing" class="bubble-hint">Nori 的回复会显示在这里</div>
				<div v-if="!replyText && !typing && !busy" class="bubble-starters" aria-label="快捷开场">
					<button v-for="phrase in QUICK_STARTERS" :key="phrase" type="button" class="starter-chip" @click.stop="pickStarter(phrase)">✦ {{ phrase }}</button>
				</div>
				<div v-if="replyText" class="bubble-text" :data-goal-reply-id="replyId" :style="{ maxWidth: bubbleW + '%' }"
					@pointerdown="startHold" @pointercancel="endHold" @pointerleave="endHold" @pointerup="endHold"
					@contextmenu.prevent="more = true">{{ visibleReply }}</div>
				<details v-if="completed?.alternatives?.length" class="bubble-text" open>
					<summary>换个说法</summary>
					<p v-for="(answer, i) in completed.alternatives" :key="i">{{ answer }}</p>
				</details>
				<div v-if="replyStatus" class="bubble-memtip" role="status">{{ replyStatus }}</div>
				<div v-if="memTip" class="bubble-memtip">{{ memTip }}</div>
			</div>
			<div v-if="audioInterrupted && !tools.silent" class="bubble-memtip" role="status">
				声音已中断
				<button type="button" class="starter-chip" @click="resumeAudio">恢复后续朗读</button>
			</div>
			<div v-if="saveWarning" class="bubble-memtip" role="alert">
				{{ saveWarning }}
				<button class="starter-chip" @click="retrySave">重试保存</button>
				<button class="starter-chip" @click="tools.copy(replyText)">复制回复</button>
			</div>
			<details v-if="pending.length" class="bubble-queue">
				<summary>已排队 {{ pending.length }} 条{{ pending[0]?.blocked ? ' · 已暂停' : '' }}</summary>
				<div v-for="(item, i) in pending" :key="item.message.id">
					第 {{ i + 1 }} 条 · {{ styleNames[item.turn.style.mode] }} · {{ item.message.content.slice(0, 25) }}
					<span v-if="item.blocked">{{ item.blocked }}</span>
					<button class="starter-chip" @click="cancel(item) && drain()">{{ item.blocked ? '重试撤回' : '撤回排队项' }}</button>
					<button v-if="item.blocked" class="starter-chip" @click="item.blocked = ''; drain()">继续排队</button>
				</div>
			</details>
			<BubbleReplyMenu v-if="more" :tools="tools" :reply="busy ? undefined : completed" :read="replyRecall.read"
				@close="more = false" @resume="recallContinuation" @rewrite="rephrase" />
			<ChatControls :tools="tools" :draft="draft" :busy="busy" @retry="send" />
			<div class="bubble-input-row">
				<button v-if="!followReply" class="bubble-shortcut" type="button" title="回到底部" aria-label="回到底部" @click="followReply = true; scrollReplyBottom()">↓</button>
				<textarea rows="1" aria-label="聊天消息"
					ref="inputEl"
					v-model="draft"
					class="bubble-input"
					placeholder="和 Nori 说点什么…"
					@keydown.enter="enter"
				></textarea>
				<button v-if="busy" class="bubble-send stop" type="button" @click.stop="stopGenerate">停止生成</button>
				<button
					v-if="!busy || draft.trim()"
					class="bubble-send"
					@click.stop="send"
					:disabled="!draft.trim()"
				>{{ busy ? "排队" : "发送" }}</button>
				<button v-if="typing && !hidden" class="bubble-options" type="button" aria-label="停止朗读" title="停止朗读" @click.stop="stopTts()">Ⅱ</button>
			</div>
			</template>
		</div>
	</div>
</template>

<style lang="less" scoped>
.bubble-root {
	position: fixed;
	inset: 0;
	background: transparent;
	user-select: none;
	-webkit-user-select: none;
	-webkit-touch-callout: none;
	-webkit-tap-highlight-color: transparent;
}
.bubble-panel {
	animation: bubble-arrive 190ms ease-out both;
	/* 面板提供稳定对比度，避免下方应用内容干扰阅读。 */
	position: absolute;
	left: 6px;
	right: 6px;
	top: 6px;
	bottom: 6px;
	display: flex;
	flex-direction: column;
	background: rgba(15, 23, 42, 0.9);
	border: 1px solid rgba(148, 163, 184, 0.18);
	border-radius: 18px;
	box-shadow: 0 -8px 30px rgba(0,0,0,0.35);
	overflow: hidden;
}
.bubble-panel.concealed > :not(.bubble-toolbar) { visibility: hidden; }
.bubble-input-row {
	/* 固定在底部 (悬浮窗下方, 可点击), 不随回复移动 */
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 8px 10px;
	border-top: 1px solid rgba(148, 163, 184, 0.14);
	flex-shrink: 0;
}
.bubble-handle {
	/* 拖动把手: 按住移动对话框窗口 */
	flex: 1;
	min-width: 0;
	height: 44px;
	display: flex;
	align-items: center;
	justify-content: flex-start;
	gap: 8px;
	padding: 0 12px;
	border-radius: 10px;
	background: transparent;
	color: #94a3b8;
	font-size: 15px;
	font-weight: 700;
	user-select: none;
	-webkit-user-select: none;
	touch-action: none;
	&.locked { opacity: 0.4; }
}
.bubble-reply {
	/* 顶部: 回复文字显示区 (含伸进悬浮窗底部留白的部分, 纯展示); 超出内部滚动 */
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	-webkit-overflow-scrolling: touch;
	padding: 10px 12px;
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: 6px;
}
.bubble-hint {
	/* 无回复时的占位提示 (回复区常驻占位用) */
	font-size: 12px;
	color: rgba(148, 163, 184, 0.55);
	margin-top: 12px;
	align-self: center;
}
.bubble-starters {
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	gap: 6px;
	margin-top: 4px;
	align-self: stretch;
}
.starter-chip {
	padding: 4px 10px;
	border-radius: 999px;
	border: 1px solid rgba(127, 212, 230, 0.25);
	background: rgba(13, 27, 51, 0.72);
	color: #cbd5e1;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
	&:active { border-color: #4fb8cc; color: #e6f1f7; }
}
.bubble-dots {
	font-size: 11px;
	color: #94a3b8;
}
.bubble-text {
	align-self: flex-start;
	max-width: 100%;
	padding: 9px 12px;
	border-radius: 14px;
	border-bottom-left-radius: 4px;
	background: rgba(51, 65, 85, 0.35);
	backdrop-filter: blur(12px);
	-webkit-backdrop-filter: blur(12px);
	border: 1px solid rgba(148, 163, 184, 0.18);
	color: #e2e8f0;
	font-size: 14px;
	line-height: 1.5;
	white-space: pre-wrap;
	word-break: normal;
	line-break: strict;
	overflow-wrap: break-word;
}
.bubble-memtip {
	align-self: flex-start;
	font-size: 11px;
	color: rgba(125, 211, 252, 0.9);
	padding: 2px 6px 0;
}
.bubble-input {
	height: auto;
	resize: none;
	font-family: inherit;
	line-height: 1.4;
	max-height: min(96px, 34vh);
	box-sizing: border-box;
	flex: 1;
	min-width: 0;
	background: rgba(30, 41, 59, 0.9);
	border: 1px solid rgba(148, 163, 184, 0.25);
	border-radius: 12px;
	padding: 8px 12px;
	color: #e2e8f0;
	font-size: 14px;
	outline: none;
}
.bubble-send {
	padding: 6px 8px;
	min-height: 36px;
	max-width: 4.5em;
	white-space: normal;
	border-radius: 12px;
	background: linear-gradient(135deg, #38bdf8 0%, #6366f1 100%);
	color: #fff;
	font-size: 13px;
	font-weight: 600;
	flex-shrink: 0;
	&:disabled { opacity: 0.4; }
	/* 停止态: 中性灰, 与"发送"区分 */
	&.stop { background: rgba(148, 163, 184, 0.32); }
}
.bubble-shortcut { color: #b4e1fc; font-size: 19px; border: 0; background: transparent; padding: 4px; }
.bubble-queue { color: #e6f4ff; font-size: 12px; padding: 4px 10px; max-height: 28vh; overflow-y: auto; overflow-wrap: anywhere; }
@media (max-width: 355px) {
	.bubble-input-row { gap: 4px; padding: 4px; }
	.bubble-send { padding: 3px 4px; font-size: 12px; max-width: 3em; }
}
.bubble-toolbar {
	display: flex;
	align-items: center;
	gap: 0;
	padding: 0 6px 0 4px;
	flex-shrink: 0;
	background: rgba(15, 23, 42, 0.88);
}
.bubble-close, .bubble-lock, .bubble-options {
	flex-shrink: 0;
	width: 44px;
	height: 44px;
	padding: 0;
	display: grid;
	place-items: center;
	border-radius: 10px;
	background: transparent;
	border: 0;
	color: #94a3b8;
	touch-action: manipulation;
	svg {
		width: 18px;
		height: 18px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.7;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	&:active { background: rgba(148, 163, 184, 0.12); }
	&:focus-visible { outline: 2px solid #7dd3fc; outline-offset: -5px; }
	&.locked {
		background: rgba(125, 211, 252, 0.08);
		color: #7dd3fc;
	}
}
@keyframes bubble-arrive { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .bubble-panel { animation: none; } }
</style>

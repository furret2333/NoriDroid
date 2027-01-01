<template>
	<transition name="chat">
	<div v-if="portraitLayout || chatOpen" v-show="!portraitLayout || !panelOpen" class="chat-panel" :class="{'history-open': chatOpen, 'portrait-chat': portraitLayout, 'keyboard-open': keyboardOpen}">
		<transition name="ai">
			<ReplyPreview v-if="portraitLayout && !chatOpen && (waiting || visiblePreview)" class="portrait-reply"
				:text="waiting ? '· · ·' : bubbleText(visiblePreview)" :source="waiting ? undefined : portraitReplySource"
				@click="portraitReplySource && !waiting ? emit('jump', portraitReplySource) : emit('openHistory')" />
		</transition>
		<button v-if="portraitLayout" class="history-toggle" type="button" :aria-expanded="chatOpen" aria-controls="chat-history" :aria-label="chatOpen ? '收起聊天记录' : '展开聊天记录'" @pointerdown="height.begin" @pointerup="height.finish" @pointercancel="height.cancel" @click="height.click">
			<svg viewBox="0 0 24 24" aria-hidden="true" :class="{expanded: chatOpen}"><path d="m6 15 6-6 6 6" /></svg>
		</button>
		<transition name="history"><div id="chat-history" class="chat-history" :data-height="level" v-show="chatOpen">
		<div class="chat-head">
			<span v-if="!portraitLayout" class="chat-title">对话 · {{ modelName }}</span>
			<button v-else class="x latest" aria-label="切换聊天记录高度" @click="level = (level + 1) % 3">{{ height.labels[level] }} ↕</button>
			<button v-if="(draft.trim() || messages.length) && !typing && !touchStreaming && !speaking" class="x latest" @click="emit('focusSession')">一起专注</button>
			<button v-if="!followingChat" type="button" class="x latest" @click="emit('latest')">回到底部</button>
			<button v-if="radioReturn" class="x latest" @click="emit('returnRadio')">回电台</button>
			<button v-if="typing || chatStreaming || touchStreaming" class="x stop" @click="emit('stopGenerate')">■ 停止生成</button>
			<button v-if="speaking" class="x stop" @click="emit('stopSpeech')">■ 停止朗读</button>
			<button class="x" aria-label="收起聊天记录" @click="chatOpen = false">✕</button>
		</div>
		<div ref="scrollElement" class="chat-msgs" :style="{ fontSize: chatFontPX, '--bubble-w': bubbleWidthNum + '%' }" @click="imageMenu = false" @scroll.passive="emit('scrollHistory', $event)">
			<div v-if="!messages.length && !waiting" class="chat-empty">和我说点什么吧</div>
			<div
				v-for="m in messages"
				:key="msgKey(m)"
				class="bubble-wrap"
				:class="m.role"
				:data-message-ts="m.ts"
				:data-message-id="m.id" tabindex="-1"
				:data-goal-reply-id="m.role === 'assistant' ? m.id : undefined"
			>
				<div v-if="m.role === 'user' && messageImageUrl(m)" class="message-image-wrap">
					<img class="message-image" :src="messageImageUrl(m) ?? ''" alt="已发送图片" />
				</div>
				<!-- 存储/历史: 一条消息; 显示: assistant 按句拆多气泡, user 保持整条 -->
				<div
					v-for="(seg, j) in messageSegments(m)"
					:key="j"
					class="bubble"
					:tabindex="canBookmark(m) ? 0 : undefined" :aria-haspopup="canBookmark(m) ? 'dialog' : undefined"
					@contextmenu="onContextMenu($event, m, j, seg)" @keydown.enter.self="bookmark(m, j, seg)"
					@pointerdown="beginHold($event, m, j, seg)" @pointermove="moveHold"
					@pointerup="cancelHold" @pointercancel="cancelHold" @pointerleave="cancelHold"
				>{{ bubbleText(seg) }}</div>
				<button v-if="m.role === 'user' && m.content.startsWith('[图片] ') && m.id" class="chat-tool"
					@click.stop="tools.error = saveArtworkNote(m).feedback">留到下次 · 图片说明</button>
				<small v-if="m.replyStatus" class="chat-tool-hint">{{ m.replyStatus === 'stopped' ? '已停止' : '连接中断' }}</small>
				<details v-if="m.alternatives?.length" class="reply-alternatives" open>
					<summary>换个说法 · {{ m.alternatives.length }} 个版本</summary>
					<p v-for="(answer, i) in m.alternatives" :key="i">{{ answer }}</p>
				</details>
			</div>
			<div v-if="waiting" class="bubble-wrap assistant"><div class="bubble typing sea-dots"><span></span><span></span><span></span></div></div>
		</div>
		</div></transition>
		<details v-if="pending.length" class="queue-hint">
			<summary>已排队 {{ pending.length }} 条{{ pending[0]?.blocked ? ' · 已暂停' : '' }}</summary>
			<div v-for="(item, i) in pending" :key="item.message.id">
				<span>第 {{ i + 1 }} 条 · {{ styleNames[item.turn.style.mode] }} · {{ item.message.content.slice(0, 32) }}</span>
				<small v-if="item.blocked" role="alert">{{ item.blocked }}</small>
				<button class="chat-tool" type="button" @click="emit('cancelQueued', item.message.id!)">{{ item.blocked ? '重试撤回' : '撤回排队项' }}</button>
				<button v-if="item.blocked" class="chat-tool" type="button" @click="emit('retryQueued', item.message.id!)">继续排队</button>
			</div>
		</details>
		<div v-if="historyFailure" class="queue-hint" role="alert">
			<span>回复尚未保存 · {{ historyFailure }}</span>
			<button class="chat-tool" type="button" @click="emit('retrySave')">重试保存</button>
			<button class="chat-tool" type="button" @click="tools.copy(lastAnswer)">复制回复</button>
		</div>
		<details v-if="discussion" class="queue-hint">
			<summary>本次选材 · {{ discussion.split("\n")[0].slice(0, 24) }}</summary>
			<p class="material-preview">{{ discussion }}</p>
			<button class="chat-tool" type="button" @click="emit('removeMaterial')">移除材料</button>
		</details>
		<div v-if="diaryReference" class="queue-hint">
			<span>引用 {{ diaryReference }} 的日记</span>
			<button class="chat-tool" type="button" @click="emit('removeDiary')">移除引用</button>
		</div>
		<div v-if="pendingImage" class="image-preview-row">
			<img class="image-preview" :src="pendingImage.dataUrl" alt="待发送图片" />
			<div class="image-preview-meta"><span>已选图片 · 仅随本条发送</span><button class="image-remove" title="移除图片" aria-label="移除图片" @click="pendingImage = null">✕</button></div>
		</div>
		<ChatControls :tools="tools" :draft="draft" :busy="typing" @retry="emit('send')" />
		<button v-if="!modelReady" class="setup-link" @click="emit('configure')">连接聊天服务 · 保留当前草稿</button>
		<button v-if="!chatOpen && speaking" class="setup-link" @click="emit('stopSpeech')">停止朗读</button>
		<div class="chat-input">
			<textarea ref="inputEl" rows="1" aria-label="消息，按 Shift 和回车换行"
				v-model="draft"
				:placeholder="modelReady ? '输入消息…' : '可以先写下想说的话…'"
				@focus="emit('composerFocus')"
				@blur="emit('composerBlur')"
				@keydown.enter="emit('inputEnter', $event)"
			></textarea>
			<div class="image-entry composer-more">
				<button class="chat-tool" type="button" aria-label="聊天工具" aria-haspopup="menu" :aria-expanded="imageMenu" @click="imageMenu = !imageMenu">
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
				</button>
				<Transition name="tools">
					<div v-if="imageMenu" class="image-menu" role="menu" @keydown.esc="imageMenu = false">
						<template v-if="pictures">
							<button role="menuitem" :disabled="imagePicking" @click="emit('chooseImage', 'album')">从相册选图</button>
							<button role="menuitem" :disabled="imagePicking" @click="emit('chooseImage', 'camera')">直接拍摄</button>
							<button class="wide" role="menuitem" @click="pictures = false">返回工具 · 识图需模型支持</button>
						</template>
						<template v-else>
							<button role="menuitem" @click="pictures = true">
								<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-4 3 2 4-5 5 6"/></svg>图片
							</button>
							<button role="menuitem" @click="imageMenu = false; emit('lookHere')">
								<svg viewBox="0 0 24 24"><path d="M2 12Q12 -2 22 12Q12 26 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>看这里
							</button>
							<button class="poke" role="menuitem" :disabled="!modelReady || typing || chatStreaming || touchStreaming" @click="imageMenu = false; emit('poke')">
								<svg viewBox="0 0 24 24"><path d="M10 21 4 13q0-3 3-1l2 2V5q2-3 4 0v6q7-1 7 4l-2 6M4 7H2m4-4L4 1m12 3 2-2"/></svg>戳戳 Nori
							</button>
							<button role="menuitem" @click="imageMenu = false; tools.menu = 'style'">
								<svg viewBox="0 0 24 24"><path d="M5 4h14q2 0 2 2v9q0 2-2 2h-9l-6 4v-4H3V6q0-2 2-2ZM7 9h10M7 13h6"/></svg>回应方式
							</button>
							<button v-if="hasNote" class="wide" role="menuitem" :disabled="!!diaryReference || !!pendingImage || !!discussion" @click="imageMenu = false; emit('recallContinuation')">接着上次</button>
						</template>
					</div>
				</Transition>
			</div>
			<button v-if="portraitBusy && !chatOpen" class="send stop" @click="emit('stopGenerate')">停止生成</button>
			<button v-if="!portraitBusy || chatOpen || draft.trim() || pendingImage || discussion" class="send"
				:aria-label="typing || touchStreaming ? '排队发送' : '发送消息'" @click="emit('send')" :disabled="!draft.trim() && !pendingImage && !discussion">
				<template v-if="typing || touchStreaming">排队</template>
				<svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 18-7-7 18-3-8-8-3Zm8 3L21 3"/></svg>
			</button>
		</div>
	</div>
</transition>
</template>

<script setup lang="ts">
import {computed, onBeforeUnmount, ref, watch} from "vue"
import ReplyPreview from "./ReplyPreview.vue"
import {useHistoryHeight} from "../composables/useHistoryHeight"
import {useReplyReveal} from "../composables/useReplyReveal"
import ChatControls from "./ChatControls.vue"
import {useComposerHeight} from "../composables/useComposerHeight"
import type {ChatControls as ChatControlModel, TurnControls} from "../composables/useChatControls"
import {styleNames} from "../services/chat/replyStyle"
import {saveArtworkNote, canResumeContinuation} from "../services/chat/continuation"
import {replyCandidate} from "../services/chat/replySource"
import type {ChatBookmark} from "../services/chat/bookmarks"
import type {ChatMsg, ImagePickedResult} from "../services/chat"
import {bubbleSegments,bubbleText} from "../services/chat/bubbles"

type PendingImage = Pick<ImagePickedResult, "dataUrl" | "mime" | "width" | "height" | "size">
const props = defineProps<{
	portraitLayout: boolean
	keyboardOpen: boolean
	panelOpen: boolean
	portraitReply: string
	portraitReplySource?: string
	modelName: string
	chatStreaming: boolean
	touchStreaming: boolean
	speaking: boolean
	typing: boolean
	messages: ChatMsg[]
	chatFontPX: string
	bubbleWidthNum: number
	pending: readonly {message: ChatMsg; turn: TurnControls; blocked?: string}[]
	tools: ChatControlModel
	historyFailure: string
	radioReturn: boolean
	diaryReference: string
	discussion?: string
	followingChat: boolean
	modelReady: boolean
	imagePicking: boolean
	imagePreviews: ReadonlyMap<number, string>
}>()
const draft = defineModel<string>("draft", {required: true})
const inputEl = ref<HTMLTextAreaElement | null>(null)
useComposerHeight(inputEl, draft)
const lastAnswer = computed(() => [...props.messages].reverse().find(m => m.role === "assistant" && !m.error)?.content ?? "")
const portraitBusy = computed(() => props.portraitLayout && (props.typing || props.chatStreaming || props.touchStreaming))
const chatOpen = defineModel<boolean>("chatOpen", {required: true})
const imageMenu = defineModel<boolean>("imageMenu", {required: true})
const pendingImage = defineModel<PendingImage | null>("pendingImage", {required: true})
const emit = defineEmits<{
	openHistory: []
	jump: [id: string]
	configure: []
	toggleHistory: []
	stopGenerate: []
	stopSpeech: []
	latest: []
	scrollHistory: [event: Event]
	cancelQueued: [id: string]
	retryQueued: [id: string]
	retrySave: []
	lookHere: []
	returnRadio: []
	recallContinuation: []
	removeDiary: []
	removeMaterial: []
	composerFocus: []
	composerBlur: []
	inputEnter: [event: KeyboardEvent]
	chooseImage: [source: "album" | "camera"]
	poke: []
	focusSession: []
	bookmarks: [candidate: ChatBookmark | null]
	send: []
}>()
const pictures = ref(false)
const hasNote = ref(false)
const height = useHistoryHeight(chatOpen, () => emit("toggleHistory"))
const {level} = height
watch(imageMenu, (open, _, cleanup) => {
	pictures.value = false
	hasNote.value = false
	if (!open) return
	let valid = true
	cleanup(() => { valid = false })
	void canResumeContinuation().then(found => { if (valid) hasNote.value = found })
})
const scrollElement = ref<HTMLElement | null>(null)
const latestMessage = computed(() => props.messages[props.messages.length - 1])
const streaming = () => props.chatStreaming || props.touchStreaming
const visibleReply = useReplyReveal(
	() => latestMessage.value?.role === "assistant" ? latestMessage.value.content : "",
	() => chatOpen.value && streaming(),
	() => latestMessage.value,
)
const visiblePreview = useReplyReveal(() => props.portraitReply, () => !chatOpen.value && streaming())
const initialReply = ref<string>()
watch(() => props.typing || streaming(), busy => {
	initialReply.value = busy ? latestMessage.value?.id : undefined
}, {flush: "sync"})
const waiting = computed(() => (props.typing || streaming()) && (
	latestMessage.value?.role !== "assistant" || latestMessage.value.id === initialReply.value ||
	!bubbleText(chatOpen.value ? visibleReply.value : visiblePreview.value).trim()))
watch(visibleReply, () => {
	const el = scrollElement.value
	if (el && chatOpen.value && props.followingChat) el.scrollTop = el.scrollHeight
}, {flush: "post"})
const locateMessage = (id: string, segment?: number) => {
	const el = Array.from(scrollElement.value?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find(el => el.dataset.messageId === id)
	el?.focus({preventScroll: true})
	const target = segment === undefined ? el : el?.querySelectorAll<HTMLElement>(".bubble")[segment] ?? el
	target?.scrollIntoView({block: "center"})
	if (target && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
		target.animate?.([{backgroundColor: "#ffc96155", transform: "translateY(5px)"}, {backgroundColor: "transparent", transform: "none"}], {duration: 720})
	}
}
function backMenu() {
	if (!imageMenu.value || !pictures.value) return false
	pictures.value = false
	return true
}
defineExpose({scrollElement, locateMessage, backMenu, focusComposer: () => inputEl.value?.focus()})
const canBookmark = (m: ChatMsg) => m.role === "assistant" && !!m.id && !m.error &&
	!((props.chatStreaming || props.touchStreaming) && props.messages[props.messages.length - 1] === m)
const bookmark = (m: ChatMsg, segment: number, text: string) => {
	if (props.panelOpen || !canBookmark(m) || !m.id) return
	emit("bookmarks", {...replyCandidate(m, segment), text: bubbleText(text)})
}
let holdTimer: ReturnType<typeof setTimeout> | undefined
let holdX = 0, holdY = 0
let held: HTMLElement | undefined
const cancelHold = () => {
	clearTimeout(holdTimer)
	holdTimer = undefined
	held?.classList.remove("press-ring")
	held = undefined
}
const beginHold = (event: PointerEvent, m: ChatMsg, segment: number, text: string) => {
	cancelHold()
	if (!canBookmark(m) || !event.isPrimary || event.button !== 0) return
	holdX = event.clientX
	holdY = event.clientY
	held = event.currentTarget as HTMLElement
	held.classList.add("press-ring")
	holdTimer = setTimeout(() => { cancelHold(); bookmark(m, segment, text) }, 550)
}
const moveHold = (event: PointerEvent) => {
	if (holdTimer && Math.hypot(event.clientX - holdX, event.clientY - holdY) > 8) cancelHold()
}
const onContextMenu = (event: MouseEvent, m: ChatMsg, segment: number, text: string) => {
	if (!canBookmark(m)) return
	event.preventDefault()
	cancelHold()
	bookmark(m, segment, text)
}
onBeforeUnmount(cancelHold)

const messageImageUrl = (message: ChatMsg): string | null => props.imagePreviews.get(message.ts) ?? null

const messageSegments = (message: ChatMsg): string[] => {
	if (message.role === "assistant") return bubbleSegments(message === latestMessage.value ? visibleReply.value : message.content)
	// 有预览时不再显示历史占位符；纯图片没有文字气泡。
	const text = messageImageUrl(message) && message.content.startsWith("[图片]")
		? message.content.slice("[图片]".length).trimStart()
		: message.content
	return text ? [text] : []
}


/**
 * v-for 稳定 key: 按消息对象身份分配自增 id (WeakMap, 不影响持久化/响应式).
 * 旧实现用数组下标作 key —— 删除错误气泡/裁剪移位后整段下标前移, Vue 错误
 * 复用 DOM 节点; 内容类 key 又会随流式增量变化导致节点重建.
 */
const msgIdMap = new WeakMap<ChatMsg, number>()
let msgIdSeq = 0
const msgKey = (m: ChatMsg): number => {
	let id = msgIdMap.get(m)
	if (id === undefined) {
		id = ++msgIdSeq
		msgIdMap.set(m, id)
	}
	return id
}
</script>

<style scoped lang="less">
@import "../assets/style/dialog-controls.less";

.chat-panel {
	position: absolute;
	left: 10px; right: 10px;
	bottom: calc(86px + env(safe-area-inset-bottom));
	max-height: 58vh;
	display: flex;
	flex-direction: column;
	/* 面板改为完全透明: 去掉整块毛玻璃, 让背景/模型透出来.
	   气泡改用自身半透明填充承担可读性 (见下), 因此这里不再需要任何背景层.
	   性能上这是净收益: 原先 ::before 的 backdrop-filter 要每帧对约半个屏幕做
	   区域重采样, 而底下的 Live2D(WebGL) 与数据海(2D canvas) 都在逐帧渲染, 共用同一个 GPU.
	   连带去掉 border 与 box-shadow —— 它们原本是框在毛玻璃块上的, 面板透明后会变成
	   悬空的一圈线和一条暗带. */
	background: transparent;
	border: none;
	/* 保留圆角: border 去掉了, 但 overflow:hidden 需要它作为裁剪半径,
	   否则滚动内容会溢出面板边界 */
	border-radius: var(--ui-radius-card);
	z-index: 12;
	overflow: hidden;
}
.chat-head {
	display: flex; justify-content: space-between; align-items: center;
	padding: 10px 14px;
	border-bottom: 1px solid var(--line-soft);
}
.chat-history {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
	overflow: hidden;
}
.chat-title {
	min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
	font-size: 14px; font-weight: 600; color: var(--fg);
}
.chat-head button { flex-shrink: 0; }
.chat-msgs {
	flex: 1; min-height: 120px; overflow-y: auto;
	padding: 12px 14px;
	display: flex; flex-direction: column; gap: 8px;
	line-height: 1.5;
	-webkit-overflow-scrolling: touch;
	touch-action: pan-y;
}
.chat-empty { text-align: center; color: var(--fg-dim); font-size: 13px; }
@import "../assets/style/chat-bubbles.less";
/* 裁剪占位符: 居中弱化显示 (重启后不再消失, FE-M4) */
.bubble-wrap.system { align-items: center; }
.bubble-wrap.system .bubble {
	background: transparent;
	border: none;
	color: var(--fg-dim);
	font-size: 12px;
}
.bubble-wrap.assistant .bubble.typing { color: var(--fg-3); }
.reply-alternatives { font-size: .9em; color: var(--fg); padding: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.reply-alternatives summary { color: var(--accent); cursor: pointer; }
.chat-head { flex-wrap: wrap; }
.chat-input textarea { resize: none; max-height: min(25vh, 132px); line-height: 1.45; font-family: inherit; }
.keyboard-open .chat-tool-hint, .keyboard-open .chat-tools > .poke { display: none; }
.chat-tools {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 0 12px 8px;
	flex-shrink: 0;
}
.chat-tool {
	min-height: 40px;
	padding: 0 12px;
	border: 1px solid var(--line-soft);
	border-radius: var(--ui-radius-ctl);
	background: var(--surface);
	color: var(--fg);
	font-size: 13px;
	white-space: nowrap;
	&:disabled { opacity: 0.4; }
}
.chat-tool-hint {
	margin-left: auto;
	color: var(--fg-dim);
	font-size: 11px;
}
.image-entry { position: relative; }
.image-menu {
	max-height: 50vh;
	overflow-y: auto;
	position: absolute;
	bottom: calc(100% + 6px);
	left: 0;
	z-index: 2;
	display: flex;
	flex-direction: column;
	width: 160px;
	padding: 4px;
	border: 1px solid var(--line-strong);
	border-radius: var(--ui-radius-ctl);
	background: rgba(15, 23, 42, 0.98);
	box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
	button {
		min-height: 44px;
		padding: 8px 12px;
		text-align: left;
		color: var(--fg);
		font-size: 14px;
		border-radius: var(--ui-radius-ctl);
		&:active { background: rgba(56, 189, 248, 0.16); }
	}
}
.image-preview-row {
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 8px 12px;
	flex-shrink: 0;
}
.image-preview {
	width: 56px;
	height: 56px;
	object-fit: cover;
	border-radius: var(--ui-radius-ctl);
}
.image-preview-meta {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex: 1;
	min-width: 0;
	color: var(--fg-3);
	font-size: 12px;
}
.image-remove { min-width: 40px; min-height: 40px; color: var(--fg); }
.message-image-wrap { max-width: var(--bubble-w, 82%); }
.message-image {
	display: block;
	max-width: 100%;
	width: 200px;
	max-height: 180px;
	object-fit: contain;
	border-radius: var(--ui-radius-card);
}
.queue-hint {
	padding: 5px 14px 0;
	font-size: 11px;
	color: var(--accent);
	text-align: right;
}

.x.stop, .x.latest {
	width: auto; min-width: 32px; height: 32px;
	padding: 0 8px;
	white-space: nowrap;
	flex-shrink: 0;
}

.chat-enter-active, .chat-leave-active { transition: opacity 0.22s ease, transform 0.26s cubic-bezier(0.2, 0.8, 0.2, 1); }
.chat-enter-from, .chat-leave-to { opacity: 0; transform: translateY(16px); }
.portrait-chat .history-enter-active, .portrait-chat .history-leave-active {
	transform-origin: bottom center;
	transition: opacity 150ms ease, transform 210ms cubic-bezier(.2,.75,.25,1);
}
.portrait-chat .history-enter-from, .portrait-chat .history-leave-to { opacity: 0; transform: translateY(6px) scaleY(.98); }

.ai-enter-active, .ai-leave-active { transition: opacity 0.24s ease, transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1); }
.ai-enter-from, .ai-leave-to { opacity: 0; transform: translateY(14px) scale(0.98); }

.chat-panel:not(.portrait-chat) {
	left: auto;
	right: calc(10px + env(safe-area-inset-right, 0px));
	width: min(52vw, 520px);
	max-height: 80vh;
}

.chat-panel.portrait-chat {
	left: calc(12px + env(safe-area-inset-left, 0px));
	right: calc(12px + env(safe-area-inset-right, 0px));
	bottom: calc(10px + env(safe-area-inset-bottom, 0px) + var(--chat-keyboard-inset, 0px));
	max-height: none;
	overflow: visible;
	border-radius: 20px;
	.history-toggle {
		align-self: center;
		width: 64px;
		height: 30px;
		flex-shrink: 0;
		display: grid;
		place-items: center;
		border-radius: 12px 12px 0 0;
		background: rgba(20, 32, 48, 0.22);
		color: rgba(238, 245, 255, 0.8);
		svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; transition: transform 0.18s ease; }
		svg.expanded { transform: rotate(180deg); }
	}
	.chat-history {
		flex: 0 1 auto;
		height: min(28vh, 260px);
		border: 1px solid rgba(228, 241, 255, 0.14);
		border-radius: 16px 16px 0 0;
		background: rgba(15, 26, 42, 0.22);
	}
	.chat-head { flex-shrink: 0; padding: 5px 10px; gap: 6px; }
	.chat-title { font-size: 12px; margin-right: auto; }
	.chat-head .x { font-size: 11px; padding: 4px 6px; }
	.chat-msgs { min-height: 0; padding: 8px 10px; gap: 6px; }
	.chat-input {
		flex-shrink: 0;
		align-items: stretch;
		padding: 8px;
		gap: 6px;
		border: 1px solid rgba(228, 241, 255, 0.18);
		border-radius: 18px;
		background: rgba(22, 34, 51, 0.3);
		backdrop-filter: blur(var(--ui-blur-chip));
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
	}
	.chat-input textarea {
		min-height: 42px;
		padding: 8px 10px;
		box-sizing: border-box;
		border-color: rgba(228, 241, 255, 0.14);
		border-radius: 12px;
		background: rgba(16, 27, 44, 0.2);
	}
	.chat-input .send { padding: 0 12px; border-radius: 12px; font-size: 13px; }
	.composer-more { display: flex; flex-shrink: 0; }
	.composer-more > .chat-tool { width: 40px; padding: 0; border-radius: 12px; font-size: 23px; font-weight: 300; background: rgba(228, 241, 255, 0.09); }
	.composer-more .image-menu { left: auto; right: 0; z-index: 3; }
	.image-menu button:disabled { opacity: 0.4; }
	.image-preview-row { padding: 5px 10px; background: rgba(16, 27, 44, 0.24); border-radius: 12px 12px 0 0; }
	.image-preview { width: 36px; height: 36px; }
	.image-preview-meta { font-size: 11px; }
	.queue-hint { padding: 4px 10px; }
	.portrait-reply {
		position: absolute;
		left: 50%;
		bottom: calc(100% + clamp(24px, 8vh, 72px));
		transform: translateX(-50%);
		width: max-content;
		max-width: calc(100% - 24px);
		padding: 10px 16px;
		border: 1px solid rgba(235, 245, 255, 0.16);
		border-radius: 18px;
		background: rgba(24, 35, 51, 0.3);
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
		backdrop-filter: blur(var(--ui-blur-bubble));
		color: #f2f6fc;
		text-shadow: 0 1px 3px rgba(0, 0, 0, 0.65);
		font-size: 14px;
		line-height: 1.6;
		text-align: center;
		white-space: pre-wrap;
		overflow-wrap: break-word;
		line-break: strict;
	}

	.portrait-reply.ai-enter-from, .portrait-reply.ai-leave-to { transform: translateX(-50%) translateY(8px); }
}


.chat-panel.portrait-chat.keyboard-open {
	.chat-history { height: min(28vh, 120px); }
	.portrait-reply { bottom: calc(100% + 8px); }
}
.material-preview { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 20vh; overflow-y: auto; }
@media (prefers-reduced-motion: reduce) {
	.chat-panel, .chat-panel *, .chat-panel *::after { animation-duration: 0s !important; transition-duration: 0s !important; }
}
.chat-panel { overflow: visible; }
.chat-panel.portrait-chat {
	max-height: calc(100vh - var(--chat-keyboard-inset, 0px) - 40px - env(safe-area-inset-top, 0px));
	.history-toggle { touch-action: none; width: 88px; height: 44px; }
	.chat-history { transition: height .23s ease; background: rgba(12,27,43,.54); }
	.chat-history[data-height="1"] { height: 49vh; }
	.chat-history[data-height="2"] { height: 88vh; background: rgba(12,27,43,.9); }
	&.keyboard-open .chat-history { max-height: calc(100vh - var(--chat-keyboard-inset, 0px) - 154px); }
	.chat-head .x, .queue-hint { font-size: 13px; }
	.chat-head .x { min-height: 38px; }
	.chat-head { max-height: 94px; overflow-y: auto; touch-action: pan-y; }
	.portrait-reply { background-color: rgba(17,35,51,.72); }
}
.chat-panel .chat-input {
	position: relative; border: 0; box-shadow: inset 0 0 0 1px #dff7ff2b; align-items: center;
	background-color: rgba(19,37,53,.76); border-radius: var(--ui-radius-ctl); padding: 7px; gap: 4px; flex-shrink: 0;
	&:focus-within { box-shadow: inset 0 0 0 1px #89dfd990, 0 5px 18px #04132045; }
	textarea { border: 0; background: transparent; box-shadow: none; padding-inline: 7px; }
	svg { display: block; width: 21px; height: 21px; stroke: currentColor; fill: none; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
	.send, .composer-more > button { display: grid; place-items: center; min-width: 44px; min-height: 44px; padding: 0 9px; }
	.send:not(.stop) { background: #82ded0; color: #0a3240; }
	.send.stop { background: #433440; color: #ffd8d3; }
	.composer-more { position: static; }
	.chat-tool svg { transition: transform .22s; }
	.chat-tool[aria-expanded=true] svg { transform: rotate(45deg); }
	.composer-more .image-menu {
		display: grid; grid-template-columns: 1fr 1fr; gap: 4px; width: min(100%, 320px); box-sizing: border-box;
		left: auto; right: 0; padding: 8px; transform-origin: calc(100% - 76px) bottom;
		max-height: min(230px, calc(100vh - var(--chat-keyboard-inset, 0px) - 115px));
		button { display: flex; align-items: center; justify-content: center; gap: 7px; padding: 5px; min-height: 50px; background: #b9eaff0d; }
		svg { color: #90ddd7; width: 19px; }
		.wide { grid-column: span 2; color: var(--accent); }
	}
}
.setup-link { align-self: center; min-height: 37px; padding: 5px 12px; color: #a2e5e5; background: #102236de; font-size: 13px; }
.tools-enter-active, .tools-leave-active { transition: transform .22s, opacity .15s; }
.tools-enter-from, .tools-leave-to { transform: scale(.86); opacity: 0; }
</style>

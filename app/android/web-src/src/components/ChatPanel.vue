<template>
	<transition name="chat">
	<div v-if="portraitLayout || chatOpen" v-show="!portraitLayout || !panelOpen" class="chat-panel" :class="{'history-open': chatOpen, 'portrait-chat': portraitLayout, 'keyboard-open': keyboardOpen}">
		<transition name="ai">
			<button v-if="portraitLayout && !chatOpen && portraitReply" class="portrait-reply" type="button" title="点击展开聊天记录" @click="emit('openHistory')">
				<span v-for="(seg, i) in bubbleSegments(visiblePreview)" :key="i" class="portrait-reply-text">{{ bubbleText(seg) }}</span>
			</button>
		</transition>
		<button v-if="portraitLayout" class="history-toggle" type="button" :aria-expanded="chatOpen" aria-controls="chat-history" :aria-label="chatOpen ? '收起聊天记录' : '展开聊天记录'" @click="emit('toggleHistory')">
			<svg viewBox="0 0 24 24" aria-hidden="true" :class="{expanded: chatOpen}"><path d="m6 15 6-6 6 6" /></svg>
		</button>
		<transition name="history"><div id="chat-history" class="chat-history" v-show="chatOpen">
		<div class="chat-head">
			<span class="chat-title">对话 · {{ modelName }}</span>
			<button v-if="!followingChat" type="button" class="x latest" @click="emit('latest')">回到底部</button>
			<button v-if="chatStreaming || touchStreaming" class="x stop" @click="emit('stopGenerate')">■ 停止生成</button>
			<button v-if="speaking" class="x stop" @click="emit('stopSpeech')">■ 停止</button>
			<button class="x" aria-label="收起聊天记录" @click="chatOpen = false">✕</button>
		</div>
		<div ref="scrollElement" class="chat-msgs" :style="{ fontSize: chatFontPX, '--bubble-w': bubbleWidthNum + '%' }" @click="imageMenu = false" @scroll.passive="emit('scrollHistory', $event)">
			<div v-if="!messages.length" class="chat-empty">和我说点什么吧</div>
			<div
				v-for="m in messages"
				:key="msgKey(m)"
				class="bubble-wrap"
				:class="m.role"
				:data-message-ts="m.ts"
				:data-message-id="m.id" tabindex="-1"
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
				<small v-if="m.replyStatus" class="chat-tool-hint">{{ m.replyStatus === 'stopped' ? '已停止' : '连接中断' }}</small>
			</div>
			<div v-if="(typing && !chatStreaming) || (touchStreaming && messages[messages.length - 1]?.role === 'user')" class="bubble-wrap assistant"><div class="bubble typing sea-dots"><span></span><span></span><span></span></div></div>
		</div>
		</div></transition>
		<details v-if="pending.length" class="queue-hint">
			<summary>已排队 {{ pending.length }} 条</summary>
			<div v-for="item in pending" :key="item.message.id">
				<span>{{ item.message.content.slice(0, 32) }}</span>
				<button class="chat-tool" type="button" @click="emit('cancelQueued', item.message.id!)">取消待发</button>
			</div>
		</details>
		<div v-if="diaryReference" class="queue-hint">
			<span>引用 {{ diaryReference }} 的日记</span>
			<button class="chat-tool" type="button" @click="emit('removeDiary')">移除引用</button>
		</div>
		<div v-if="pendingImage" class="image-preview-row">
			<img class="image-preview" :src="pendingImage.dataUrl" alt="待发送图片" />
			<div class="image-preview-meta"><span>已选图片 · 仅随本条发送</span><button class="image-remove" title="移除图片" aria-label="移除图片" @click="pendingImage = null">✕</button></div>
		</div>
		<div class="chat-input">
			<input
				v-model="draft"
				:placeholder="modelReady ? '输入消息…' : '请先在设置里配置 API Key 和模型'"
				@focus="emit('composerFocus')"
				@blur="emit('composerBlur')"
				@keydown.enter="emit('inputEnter', $event)"
			/>
			<div v-if="portraitLayout" class="image-entry composer-more">
				<button class="chat-tool" type="button" title="聊天工具" aria-label="聊天工具" aria-haspopup="menu" :aria-expanded="imageMenu" @click="imageMenu = !imageMenu">＋</button>
				<div v-show="imageMenu" class="image-menu" role="menu" @keydown.esc="imageMenu = false">
					<button role="menuitem" :disabled="imagePicking" @click="emit('chooseImage', 'album')">{{ imagePicking ? '选图中…' : '从相册选图' }}</button>
					<button role="menuitem" :disabled="imagePicking" @click="emit('chooseImage', 'camera')">直接拍摄</button>
					<button class="poke" role="menuitem" :disabled="!modelReady || typing || chatStreaming || touchStreaming" @click="imageMenu = false; emit('poke')">戳戳 Nori</button>
					<button role="menuitem" :disabled="!!diaryReference || !!pendingImage" @click="imageMenu = false; emit('recallContinuation')">接着上次</button>
					<button role="menuitem" @click="imageMenu = false; emit('focusSession')">一起专注</button>
					<button role="menuitem" @click="imageMenu = false; emit('bookmarks', null)">收藏的回复</button>
				</div>
			</div>
			<button class="send" :class="{stop: portraitLayout && (chatStreaming || touchStreaming)}" @click="portraitLayout && (chatStreaming || touchStreaming) ? emit('stopGenerate') : emit('send')" :disabled="!(portraitLayout && (chatStreaming || touchStreaming)) && !draft.trim() && !pendingImage">{{ portraitLayout && (chatStreaming || touchStreaming) ? '停止' : '发送' }}</button>
		</div>
		<div v-if="!portraitLayout" class="chat-tools">
			<div class="image-entry">
				<button class="chat-tool" title="聊天工具" aria-haspopup="menu" :aria-expanded="imageMenu" :disabled="imagePicking" @click="imageMenu = !imageMenu">{{ imagePicking ? '选图中…' : '更多' }}</button>
				<div v-if="imageMenu" class="image-menu" role="menu" @keydown.esc="imageMenu = false">
					<button role="menuitem" @click="emit('chooseImage', 'album')">从相册选图</button>
					<button role="menuitem" @click="emit('chooseImage', 'camera')">直接拍摄</button>
					<button role="menuitem" :disabled="!!diaryReference || !!pendingImage" @click="imageMenu = false; emit('recallContinuation')">接着上次</button>
					<button role="menuitem" @click="imageMenu = false; emit('focusSession')">一起专注</button>
					<button role="menuitem" @click="imageMenu = false; emit('bookmarks', null)">收藏的回复</button>
				</div>
			</div>
			<button class="chat-tool poke" title="戳戳 Nori，聊一句" @click="emit('poke')" :disabled="!modelReady || typing || chatStreaming || touchStreaming">戳戳</button>
			<span class="chat-tool-hint">识图需模型支持</span>
		</div>
	</div>
</transition>
</template>

<script setup lang="ts">
import {computed, onBeforeUnmount, ref, watch} from "vue"
import {useReplyReveal} from "../composables/useReplyReveal"
import type {ChatBookmark} from "../services/chat/bookmarks"
import type {ChatMsg, ImagePickedResult} from "../services/chat"
import {bubbleSegments,bubbleText} from "../services/chat/bubbles"

type PendingImage = Pick<ImagePickedResult, "dataUrl" | "mime" | "width" | "height" | "size">
const props = defineProps<{
	portraitLayout: boolean
	keyboardOpen: boolean
	panelOpen: boolean
	portraitReply: string
	modelName: string
	chatStreaming: boolean
	touchStreaming: boolean
	speaking: boolean
	typing: boolean
	messages: ChatMsg[]
	chatFontPX: string
	bubbleWidthNum: number
	pending: readonly {message: ChatMsg}[]
	diaryReference: string
	followingChat: boolean
	modelReady: boolean
	imagePicking: boolean
	imagePreviews: ReadonlyMap<number, string>
}>()
const draft = defineModel<string>("draft", {required: true})
const chatOpen = defineModel<boolean>("chatOpen", {required: true})
const imageMenu = defineModel<boolean>("imageMenu", {required: true})
const pendingImage = defineModel<PendingImage | null>("pendingImage", {required: true})
const emit = defineEmits<{
	openHistory: []
	toggleHistory: []
	stopGenerate: []
	stopSpeech: []
	latest: []
	scrollHistory: [event: Event]
	cancelQueued: [id: string]
	recallContinuation: []
	removeDiary: []
	composerFocus: []
	composerBlur: []
	inputEnter: [event: KeyboardEvent]
	chooseImage: [source: "album" | "camera"]
	poke: []
	focusSession: []
	bookmarks: [candidate: ChatBookmark | null]
	send: []
}>()
const scrollElement = ref<HTMLElement | null>(null)
const latestMessage = computed(() => props.messages[props.messages.length - 1])
const streaming = () => props.chatStreaming || props.touchStreaming
const visibleReply = useReplyReveal(
	() => latestMessage.value?.role === "assistant" ? latestMessage.value.content : "",
	() => chatOpen.value && streaming(),
	() => latestMessage.value,
)
const visiblePreview = useReplyReveal(() => props.portraitReply, () => !chatOpen.value && streaming())
watch(visibleReply, () => {
	const el = scrollElement.value
	if (el && chatOpen.value && props.followingChat) el.scrollTop = el.scrollHeight
}, {flush: "post"})
const locateMessage = (id: string) => {
	const el = Array.from(scrollElement.value?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find(el => el.dataset.messageId === id)
	el?.focus({preventScroll: true})
	el?.scrollIntoView({block: "center"})
}
defineExpose({scrollElement, locateMessage})
const canBookmark = (m: ChatMsg) => m.role === "assistant" && !!m.id && !m.error &&
	!((props.chatStreaming || props.touchStreaming) && props.messages[props.messages.length - 1] === m)
const bookmark = (m: ChatMsg, segment: number, text: string) => {
	if (props.panelOpen || !canBookmark(m) || !m.id) return
	emit("bookmarks", {messageId: m.id, segment, text: bubbleText(text), ts: m.ts})
}
let holdTimer: ReturnType<typeof setTimeout> | undefined
let holdX = 0, holdY = 0
const cancelHold = () => { clearTimeout(holdTimer); holdTimer = undefined }
const beginHold = (event: PointerEvent, m: ChatMsg, segment: number, text: string) => {
	cancelHold()
	if (!canBookmark(m) || !event.isPrimary || event.button !== 0) return
	holdX = event.clientX
	holdY = event.clientY
	holdTimer = setTimeout(() => bookmark(m, segment, text), 550)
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
	.chat-input input {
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
	.portrait-reply-text { display: block; max-width: min(80vw, 520px); }
	.portrait-reply.ai-enter-from, .portrait-reply.ai-leave-to { transform: translateX(-50%) translateY(8px); }
}


.chat-panel.portrait-chat.keyboard-open {
	.chat-history { height: min(28vh, 120px); }
	.portrait-reply { bottom: calc(100% + 8px); }
}
@media (prefers-reduced-motion: reduce) {
	.chat-panel, .chat-panel *, .chat-panel *::after { animation-duration: 0s !important; transition-duration: 0s !important; }
}
</style>

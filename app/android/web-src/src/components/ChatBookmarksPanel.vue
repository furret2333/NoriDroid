<template>
	<div class="bookmarks">
		<header class="capsule-head">
			<div>
				<h3>珍藏语录</h3>
			</div>
			<span class="nori-pill accent">{{ items.length }} 句</span>
		</header>

		<section v-if="candidate" class="candidate-card">
			<blockquote>{{ candidate.text }}</blockquote>
			<div class="card-actions">
				<button class="mini" @click="copy(candidate)">复制</button>
				<button class="mini" :disabled="!canVerify" @click="act(candidate, 'quote')">引用</button>
				<button class="mini" :class="{gold: selected}" :aria-pressed="selected" @click="change(candidate, !selected)">{{ selected ? '★ 已收藏' : '收藏' }}</button>
				<button class="mini" title="重新回答并保留原回复" :disabled="!canVerify || busy" @click="act(candidate, 'rewrite')">换个说法</button>
				<button class="mini" :aria-expanded="extra" @click="extra = !extra">更多</button>
			</div>
			<div v-if="extra" class="card-actions">
				<button class="mini" :disabled="!canVerify" @click="act(candidate, 'radio')">引用做节目</button>
				<button class="mini" :disabled="!canVerify" @click="act(candidate, 'next')">留到下次</button>
			</div>
			<small v-if="!canVerify">无法核对原句的来源，仍可复制。</small>
			<slot v-if="extra" name="recall" :message-id="candidate.messageId" />
		</section>

		<p role="status" class="status-note">{{ feedback }}</p>

		<label v-if="items.length" class="search-field">
			<span>搜索原话</span>
			<input v-model="query" type="search" placeholder="输入记得的几个字…" />
		</label>

		<div v-if="!items.length && !feedback" class="nori-empty">
			<p>这里还没有收进时空胶囊的话</p>
			<small>长按 Nori 的一句回复，就可以把它单独珍藏在这里，随时翻看或做成纪念卡。</small>
		</div>
		<div v-else-if="items.length && !matches.length" class="nori-empty">
			<p>没有找到这句话。</p>
			<small>试试换一个关键词，或者清空搜索框查看全部珍藏。</small>
		</div>

		<article v-for="item in matches" :key="JSON.stringify([item.messageId, item.segment, item.text])" class="quote-card">
			<div class="quote-top">
				<small>{{ new Date(item.ts).toLocaleDateString('zh-CN') }} · Nori</small>
				<span v-if="!sourceIds.has(item.messageId)" class="quote-dim">原对话已归档</span>
			</div>
			<blockquote>{{ item.text }}</blockquote>
			<div class="card-actions">
				<button v-if="sourceIds.has(item.messageId)" class="mini" @click="emit('jump', item.messageId, item.segment)">回到原对话</button>
				<button class="mini" @click="makeCard(item)">纪念卡</button>
				<button class="mini accent-btn" @click="sendToRadio(item)">做成电台</button>
				<button class="mini danger-btn" @click="change(item, false)">取消收藏</button>
			</div>
		</article>

		<section v-if="cardUrl" class="card-preview" aria-label="语录纪念卡预览">
			<div class="preview-head">
				<div class="preview-ops">
					<button type="button" class="mini primary-btn" @click="saveCard">保存图片</button>
					<button type="button" class="mini" @click="cardUrl = ''">关闭</button>
				</div>
			</div>
			<img :src="cardUrl" alt="Nori 语录纪念卡" />
		</section>
	</div>
</template>

<script setup lang="ts">
import {computed, ref} from "vue"
import {listBookmarks, sameBookmark, setBookmark, type ChatBookmark} from "../services/chat/bookmarks"
import {renderBookmarkCard} from "../services/chat/bookmarkCard"
import {getStorageDir, type ChatMsg} from "../services/chat"
import {attachQuote, quoteForRadio, readReply, type ChatQuote} from "../services/chat/replySource"
import {saveContinuationNote} from "../services/chat/continuation"

const props = defineProps<{candidate: ChatBookmark | null; messages: readonly ChatMsg[]; busy: boolean}>()
const emit = defineEmits<{
	saved: []
	jump: [id: string, segment: number]
	radio: [payload: {title: string; summary: string; messageId?: string}]
	quote: [item: ChatQuote]
	rewrite: [item: ChatQuote]
}>()
const canVerify = computed(() => {
	if (!props.candidate) return false
	try { return !!readReply(props.candidate) } catch { return false }
})
const copy = async (item: ChatBookmark) => {
	try { await navigator.clipboard.writeText(item.text); feedback.value = "已复制原句。" }
	catch { feedback.value = "无法访问剪贴板，请长按原句复制。" }
}
const act = (item: ChatBookmark, action: "quote" | "rewrite" | "radio" | "next") => {
	try {
		const quote = attachQuote(item)
		if (action === "radio") emit("radio", quoteForRadio(quote))
		else if (action === "quote") emit("quote", quote)
		else if (action === "rewrite") emit("rewrite", quote)
		else feedback.value = saveContinuationNote(quote.text, {kind: "message", id: quote.messageId, version: quote.version}).feedback
	} catch (error) { feedback.value = (error as Error).message }
}

const extra = ref(false)
const query = ref("")
const feedback = ref("")
const cardUrl = ref("")
const cardDateStamp = ref("")
const items = ref<ChatBookmark[]>([])
try { items.value = listBookmarks() } catch { feedback.value = "收藏读取失败，请检查存储后重新打开。" }

const sourceIds = computed(() => new Set(props.messages.map(m => m.id)))
const selected = computed(() => !!props.candidate && items.value.some(b => sameBookmark(b, props.candidate!)))
const matches = computed(() => items.value.filter(b => b.text.toLowerCase().includes(query.value.trim().toLowerCase())))

const change = (item: ChatBookmark, saved: boolean) => {
	try {
		items.value = setBookmark(item, saved)
		if (saved) emit("saved")
		feedback.value = saved ? "已收藏" : "已取消收藏"
	} catch (err) { feedback.value = err instanceof Error ? err.message : "收藏保存失败" }
}

const makeCard = (item: ChatBookmark) => {
	try {
		cardUrl.value = renderBookmarkCard(item)
		const d = new Date(item.ts)
		cardDateStamp.value = Number.isFinite(d.getTime())
			? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
			: "0000-00-00"
		feedback.value = "已生成语录纪念卡，可保存为图片。"
	} catch (err) {
		feedback.value = err instanceof Error ? err.message : "纪念卡生成失败"
	}
}

const saveCard = () => {
	if (!cardUrl.value) return
	const stamp = cardDateStamp.value || "0000-00-00"
	const bridge = window.NoriChat as unknown as {saveDiaryImage?: (name: string, data: string) => string} | undefined
	if (bridge?.saveDiaryImage) {
		const r = bridge.saveDiaryImage(`nori-diary-${stamp}-${Date.now()}.png`, cardUrl.value)
		feedback.value = r === "ok" ? `纪念卡已保存到 ${getStorageDir() || "Download/NoriDroid/"}` : "图片保存失败，请检查存储权限"
		if (r === "ok") cardUrl.value = ""
		return
	}
	const a = document.createElement("a")
	a.download = `nori-quote-${stamp}.png`
	a.href = cardUrl.value
	a.click()
	feedback.value = "已发起图片下载"
	cardUrl.value = ""
}

const sendToRadio = (item: ChatBookmark) => {
	if (sourceIds.value.has(item.messageId) && !item.messageId.startsWith("legacy:")) {
		act(item, "radio")
		return
	}
	const clean = item.text.replace(/\s+/g, " ").trim()
	emit("radio", {
		title: clean.slice(0, 28) + (clean.length > 28 ? "…" : ""),
		summary: `从珍藏的一句话聊起：「${clean.slice(0, 520)}」`,
	})
}
</script>

<style scoped lang="less">
@import "../assets/style/dialog-controls.less";

.bookmarks { display: grid; gap: 12px; color: var(--fg); }
.capsule-head {
	display: flex; align-items: flex-end; justify-content: space-between; gap: 10px;
	h3 { margin: 3px 0 0; font-size: 18px; }
}
.candidate-card,
.quote-card,
.card-preview {
	padding: 13px 14px;
	background: var(--px-panel);
	border: 1px solid var(--ui-line-c-soft);
	border-radius: var(--ui-radius-card);
	box-shadow: var(--ui-shadow);
}
.candidate-card { border-color: var(--px-cyan); }
.quote-card { border-left: 3px solid var(--px-cyan); }
.quote-top {
	display: flex; align-items: center; justify-content: space-between; gap: 8px;
	small { color: var(--px-cyan); font-size: 11px; }
}
.quote-dim { font-size: 11px; color: var(--fg-3); }
blockquote {
	margin: 8px 0 12px;
	font-size: 14px;
	line-height: 1.65;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
	color: var(--fg);
}
.card-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.card-actions .mini { padding: 6px 11px; font-size: 12px; }
.primary-btn {
	background: var(--px-cyan);
	border-color: var(--px-cyan);
	color: var(--px-bg);
	font-weight: 600;
	text-decoration: none;
}
.accent-btn { color: var(--px-cyan); border-color: color-mix(in srgb, var(--px-cyan) 45%, transparent); }
.danger-btn { color: var(--px-red); border-color: color-mix(in srgb, var(--px-red) 40%, transparent); }
.status-note { margin: 0; font-size: 12px; color: var(--px-hilite); }
.status-note:empty { display: none; }
.search-field {
	display: grid; gap: 5px; font-size: 12px; color: var(--fg-2);
	input {
		display: block; box-sizing: border-box; width: 100%;
		padding: 9px 12px; font: inherit; color: var(--fg);
		background: var(--px-panel); border: 1px solid var(--ui-line-c);
		border-radius: var(--ui-radius-ctl);
	}
}
.card-preview {
	display: grid; gap: 10px; border-color: var(--px-cyan);
	img { display: block; width: 100%; border-radius: var(--ui-radius-ctl); }
}
.preview-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.preview-ops { display: flex; gap: 6px; }
.candidate-card .card-actions .mini { min-height: 44px; padding-inline: 8px; font-size: 13px; }
.gold { color: #ffdc92; animation: favorite .3s ease-out; }
@keyframes favorite { 45% { scale: 1.09; background: #f6b04c42; } }
</style>

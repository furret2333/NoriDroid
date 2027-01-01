<template>
	<dialog v-if="item && !blocked" ref="dialog" open class="share-preview" aria-labelledby="share-title" @cancel.prevent>
		<h2 id="share-title">分享给 Nori</h2>
		<label>预览并编辑文字<textarea v-model="text" rows="6" /></label>
		<p>{{ hasDraft ? '这段文字会追加到现有草稿。' : '加入聊天框后，可继续编辑或发送。' }}</p>
		<button v-if="link" class="mini" @click="emit('external', link.href)">去原站 · {{ link.hostname }} ↗</button>
		<p v-if="error" role="alert">{{ error }}</p>
		<div><button class="mini" @click="finish(false)">丢弃这条分享</button>
			<button class="mini" :disabled="!text.trim()" @click="finish(true)">加入聊天草稿</button>
			<button class="mini" :disabled="!text.trim() || radioBusy || text.length > 1800" @click="finish('radio')">电台聊这一条</button>
			<small v-if="text.length > 1800">电台选材请精简至 1800 字以内</small></div>
	</dialog>
</template>

<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, watch} from "vue"
defineProps<{hasDraft: boolean; blocked: boolean; radioBusy?: boolean}>()
const emit = defineEmits<{accept: [text: string]; radio: [text: string]; external: [url: string]}>()
interface SharedText {id: string; text: string}
const bridge = () => (window as Window & {NoriShare?: {peek(): string; acknowledge(id: string): boolean}}).NoriShare
const dialog = ref<HTMLDialogElement>()
const item = ref<SharedText | null>(null)
const text = ref("")
const error = ref("")
const link = computed(() => {
	try {
		const url = new URL(text.value.trim())
		if (url.protocol === "https:" && !url.username && !url.password) return url
	} catch { /* 普通文字 */ }
})
const readNext = () => {
	if (item.value) return
	const raw = bridge()?.peek()
	if (!raw) return
	const share: SharedText = JSON.parse(raw)
	item.value = share
	text.value = share.text
	error.value = ""
}
watch(dialog, el => {
	if (el?.showModal) { el.close(); el.showModal() }
}, {flush: "post"})
const finish = (accept: boolean | "radio") => {
	if (!item.value) return
	if (!bridge()?.acknowledge(item.value.id)) { error.value = "这条分享处理失败，请重试。"; return }
	if (accept === "radio") emit("radio", text.value.trim())
	else if (accept) emit("accept", text.value.trim())
	item.value = null
	readNext()
}
onMounted(() => { window.addEventListener("nori-shared-text", readNext); readNext() })
onBeforeUnmount(() => window.removeEventListener("nori-shared-text", readNext))
</script>

<style scoped lang="less">
@import "../assets/style/dialog-controls.less";
.share-preview { position: fixed; inset: 0; margin: auto; z-index: 85; box-sizing: border-box; width: ~"min(92vw, 420px)"; max-height: 88vh; overflow: auto; padding: 18px; background: var(--px-panel); color: var(--fg); border: 1px solid var(--ui-line-c); border-radius: var(--ui-radius-panel); }
.share-preview::backdrop { background: rgba(2,6,23,.72); }
h2 { font-size: 19px; margin: 0 0 14px; }
label, p { font-size: 13px; }
textarea { display: block; width: 100%; box-sizing: border-box; margin-top: 6px; color: var(--fg); background: var(--px-panel-2); }
div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>

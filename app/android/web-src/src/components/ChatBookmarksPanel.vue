<template>
	<div class="bookmarks">
		<section v-if="candidate">
			<blockquote>{{ candidate.text }}</blockquote>
			<button class="mini" @click="change(candidate, !selected)">{{ selected ? '取消收藏这句话' : '收藏这句话' }}</button>
		</section>
		<p role="status">{{ feedback }}</p>
		<label v-if="items.length">搜索原话<input v-model="query" type="search" placeholder="输入记得的几个字" /></label>
		<p v-if="!items.length && !feedback">长按 Nori 的一句回复，即可收藏。</p>
		<p v-else-if="items.length && !matches.length">没有找到这句话。</p>
		<article v-for="item in matches" :key="JSON.stringify([item.messageId, item.segment, item.text])">
			<small>{{ new Date(item.ts).toLocaleDateString() }} · Nori</small>
			<blockquote>{{ item.text }}</blockquote>
			<button v-if="sourceIds.has(item.messageId)" class="mini" @click="emit('jump', item.messageId)">回到原对话</button>
			<small v-else>原对话已不在当前聊天记录中</small>
			<button class="mini" @click="change(item, false)">取消收藏</button>
		</article>
	</div>
</template>

<script setup lang="ts">
import {computed, ref} from "vue"
import {listBookmarks, sameBookmark, setBookmark, type ChatBookmark} from "../services/chat/bookmarks"
import type {ChatMsg} from "../services/chat"
const props = defineProps<{candidate: ChatBookmark | null; messages: readonly ChatMsg[]}>()
const emit = defineEmits<{jump: [id: string]}>()
const query = ref("")
const feedback = ref("")
const items = ref<ChatBookmark[]>([])
try { items.value = listBookmarks() } catch { feedback.value = "收藏读取失败，请检查存储后重新打开。" }
const sourceIds = computed(() => new Set(props.messages.map(m => m.id)))
const selected = computed(() => !!props.candidate && items.value.some(b => sameBookmark(b, props.candidate!)))
const matches = computed(() => items.value.filter(b => b.text.includes(query.value.trim())))
const change = (item: ChatBookmark, saved: boolean) => {
	try {
		items.value = setBookmark(item, saved)
		feedback.value = saved ? "已收藏" : "已取消收藏"
	} catch (err) { feedback.value = err instanceof Error ? err.message : "收藏保存失败" }
}
</script>

<style scoped lang="less">
@import "../assets/style/dialog-controls.less";
.bookmarks { display: grid; gap: 12px; color: var(--fg); }
article, section { padding: 12px; border: 1px solid var(--ui-line-c-soft); border-radius: var(--ui-radius-ctl); }
blockquote { margin: 8px 0 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
small { color: var(--fg-2); }
button { margin: 0 6px 4px 0; }
p { margin: 0; font-size: 13px; }
p:empty { display: none; }
input { display: block; box-sizing: border-box; width: 100%; margin-top: 5px; }
</style>

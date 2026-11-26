<script setup lang="ts">
import {nextTick,ref,watch,type UnwrapNestedRefs} from "vue"
import type {useRadioIdeas} from "../composables/useRadioIdeas"
import {bubbleSegments,bubbleText} from "../services/chat/bubbles"
const props = defineProps<{ideas:UnwrapNestedRefs<ReturnType<typeof useRadioIdeas>>; busy:boolean; replying:boolean}>()
defineEmits<{confirm:[]}>()
const log = ref<HTMLElement>()
watch([()=>props.ideas.turns.length,()=>props.replying],async()=>{ await nextTick(); if(log.value) log.value.scrollTop=log.value.scrollHeight })
</script>
<template><section class="idea-chat" aria-label="灵感对话"><h2>和 Nori 聊聊</h2>
<div ref="log" class="idea-log" role="log" aria-label="灵感对话记录">
	<div class="bubble-wrap assistant" aria-label="Nori"><div class="bubble">今天有什么小事，让你忍不住想多说两句？</div></div>
	<div v-for="(turn,index) in ideas.turns" :key="index" class="bubble-wrap" :class="turn.speaker === '我' ? 'user' : 'assistant'" :aria-label="turn.speaker">
		<div v-for="(part,partIndex) in turn.speaker === '我' ? [turn.text] : bubbleSegments(turn.text)" :key="partIndex" class="bubble">{{ bubbleText(part) }}</div>
	</div>
	<div v-if="replying" class="bubble-wrap assistant" aria-label="Nori 正在回复"><div class="bubble typing sea-dots"><span></span><span></span><span></span></div></div>
</div>
<form class="chat-input" @submit.prevent="ideas.reply()"><input aria-label="聊聊你的想法" v-model="ideas.draft" maxlength="800" placeholder="输入消息…"/><button class="send" :disabled="busy || (!ideas.draft.trim() && ideas.turns[ideas.turns.length-1]?.speaker !== '我')">{{ !busy && !ideas.draft.trim() && ideas.turns[ideas.turns.length-1]?.speaker === '我' ? '重试回复' : '发送' }}</button></form>
<button v-if="ideas.turns.length && !ideas.proposal" :disabled="busy || !!ideas.draft.trim()" @click="ideas.summarize">整理成话题</button>
<section v-if="ideas.proposal" class="proposal"><h3>我们聊出的主题</h3><label>标题<input v-model="ideas.proposal.title" maxlength="120"/></label><label>想聊的角度<textarea v-model="ideas.proposal.summary" rows="3" maxlength="600"/></label><button :disabled="busy || !!ideas.draft.trim() || !ideas.proposal.title.trim() || !ideas.proposal.summary.trim()" @click="$emit('confirm')">确认主题并制作</button></section>
</section></template>
<style scoped lang="less">
@import "../assets/style/chat-bubbles.less";
.idea-chat{padding:10px 0 16px}.idea-chat h2{font-size:21px;margin:0 0 12px}.idea-log{display:flex;flex-direction:column;gap:8px;padding:8px 2px;max-height:32dvh;overflow-y:auto;overscroll-behavior:contain}.chat-input{margin:10px 0}.proposal input,.proposal textarea,.proposal button,.idea-chat>button{font:inherit;color:var(--px-text);background:var(--px-panel);border:1px solid var(--px-stroke);border-radius:var(--ui-radius-ctl);padding:10px;box-sizing:border-box}.idea-chat input{flex:1;min-width:0}.proposal button:not(:disabled),.idea-chat>button:not(:disabled){cursor:pointer;border-color:var(--px-cyan)}.idea-chat button:disabled{opacity:.5}.proposal label,.proposal input,.proposal textarea{display:block;width:100%;margin:6px 0}.proposal button{background:var(--px-cyan);color:var(--px-bg)}
</style>

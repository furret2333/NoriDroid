<script setup lang="ts">
import {useRadioFeed} from "../composables/useRadioFeed"
import type {Topic} from "../services/radio/feed"
const props = defineProps<{interests: string[]}>()
defineEmits<{make:[topic:Topic]; follow:[category:string]; source:[url:string]; direct:[]}>()
const {query,following,visible,results,updated,notice,refreshing,searching,refresh,search} = useRadioFeed(() => props.interests)
const date = (value:string | number) => new Date(value).toLocaleDateString("zh-CN")
</script>
<template>
<section class="newsroom" aria-label="电台选题流">
<div class="mast"><div><small>NORI FM / EDITOR'S DESK</small><h2>选题台</h2></div><button @click="$emit('direct')">自己点题</button></div>
<div class="channels"><button :aria-pressed="!following" @click="following=false">推荐</button><button :aria-pressed="following" @click="following=true">关注</button><button class="sync" :disabled="refreshing" @click="refresh">{{ refreshing ? '刷新中' : '刷新' }}</button></div>
<form role="search" @submit.prevent="search"><input v-model="query" type="search" aria-label="搜索选题" placeholder="搜索选题、来源或关键词" maxlength="100"/><button v-if="query.trim()" :disabled="searching">{{ searching ? '检索中' : '联网搜播客' }}</button></form>
<p class="meta" role="status">{{ notice || (results ? 'Apple 播客检索结果' : updated ? '缓存更新于 '+new Date(updated).toLocaleString('zh-CN') : '本机常青选题') }}</p>
<p v-if="!visible.length">{{ results ? '这个关键词没有找到播客单集。' : query ? '本机未找到匹配内容。' : '还没有匹配的选题，去推荐里关注感兴趣的栏目。' }}</p>
<article v-for="item in visible" :key="item.url || item.title"><small>{{ item.source }} <time v-if="item.published" :datetime="item.published"> · {{ date(item.published) }}</time></small><h3>{{ item.title }}</h3><p>{{ item.summary }}</p><footer><button class="make" @click="$emit('make',item)">制作节目</button><button data-external v-if="item.url" @click="$emit('source',item.url)">看原文 ↗</button><button :aria-pressed="interests.includes(item.category)" @click="$emit('follow',item.category)">{{ interests.includes(item.category) ? '已关注' : '+ 关注' }} · {{ item.category }}</button></footer></article>
</section></template>
<style scoped>
.newsroom{color:var(--px-text);text-align:left}.mast,.channels,form,footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.mast{justify-content:space-between;padding:16px 0 10px}.mast h2{font-size:23px;margin:2px 0}.mast small,article small{color:var(--px-cyan)}.sync{margin-left:auto}.channels{border-bottom:1px solid var(--px-line);padding-bottom:8px}button,input{font:inherit;color:inherit;background:var(--px-panel);border:1px solid var(--px-stroke);border-radius:var(--ui-radius-ctl);min-height:42px;padding:6px 10px;cursor:pointer}button:active{transform:translateY(1px)}button:disabled{opacity:.55}.make,.channels button[aria-pressed=true]{color:var(--px-bg);background:var(--px-cyan)}form{margin:10px 0}input{min-width:100px;flex:1}.meta,small{font-size:12px}.meta{color:var(--px-grey);margin:6px 0}article{padding:18px 0;border-bottom:1px solid var(--px-line);overflow-wrap:anywhere}h3{margin:6px 0;font-size:18px}article p{line-height:1.6;margin:8px 0 12px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}footer button{font-size:13px}
</style>

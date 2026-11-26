<script setup lang="ts">
import {computed, ref, type UnwrapNestedRefs} from "vue"
import type {useRadio} from "../composables/useRadio"
import RadioFeed from "./RadioFeed.vue"
import RadioBooth from "./RadioBooth.vue"
import RadioIdeaChat from "./RadioIdeaChat.vue"
import type {Topic} from "../services/radio/feed"
import {clock, duration, formats, sections, type Episode} from "../services/radio/program"
const props = defineProps<{radio: UnwrapNestedRefs<ReturnType<typeof useRadio>>}>()
const emit = defineEmits<{close: []; source:[url:string]; feedback:[]}>()
type View = "home" | "feed" | "direct" | "confirm" | "studio" | "listen" | "archive"
const radio = props.radio
const tab = ref<View>(radio.job ? (["Nori 正在听","正在整理灵感"].includes(radio.job) ? "home" : radio.job.includes("选题") ? "direct" : "studio") : radio.active ? "listen" : "home")
const {ideas} = radio
const custom = ref("")
const evergreen = ref(false)
const instructions = computed(() => radio.selected)
const ready = computed(() => !!instructions.value?.chapters.length && instructions.value.chapters.every(part => part.seconds > 0))
const chapterStarts = computed(() => { let elapsed = 0; return instructions.value?.chapters.map(part => { const start = elapsed; elapsed += part.seconds; return start }) || [] })
const recent = computed(() => /最近|近期|这周|本周|今日|今天|新闻/.test(radio.title))
const choose = (text: string) => { fromChat.value = false; source.value = undefined; radio.title = text.trim(); radio.cards = []; evergreen.value = false; tab.value = "confirm" }
const open = (view: View) => { radio.message = ""; radio.cards = []; tab.value = view }
const fromChat = ref(false)
const source = ref<Topic>()
const make = (topic:Topic) => {
	fromChat.value = false; radio.title = topic.title; radio.minutes = 3; radio.format = "好奇研究所"; source.value = topic.url ? topic : undefined
	void produce()
}
const feedback = (event:MouseEvent) => { if ((event.target as Element)?.closest('button:not(:disabled):not([data-external])')) emit('feedback') }
const confirmIdea = () => {
	if (radio.job || !ideas.proposal?.title.trim() || !ideas.proposal.summary.trim()) return
	source.value = undefined; fromChat.value = true; radio.title = ideas.proposal.title.trim(); void produce()
}
const produce = async () => {
	const previous = radio.selected?.id
	tab.value = "studio"
	await radio.produce(undefined,source.value, fromChat.value ? ideas.proposal?.summary.trim() : undefined)
	const created = radio.selected && radio.selected.id !== previous
	if (created && fromChat.value) { ideas.reset(); fromChat.value = false }
	tab.value = created ? "listen" : fromChat.value ? "home" : "confirm"
}
const resume = (item: Episode) => { radio.select(item); tab.value = "listen"; void radio.start() }
const step = computed(() => ["home", "feed", "direct"].includes(tab.value) ? 0 : ["confirm", "studio"].includes(tab.value) ? 1 : 2)
</script>
<template>
<section class="radio-page" :class="{'broadcast':tab === 'home'}" @click="feedback" @touchstart.stop @touchmove.stop @touchend.stop @touchcancel.stop aria-label="Nori 电台">
<header><div class="brand"><img :src="'./icons/dock-radio.svg'" alt=""/><h1>Nori 电台</h1></div><button aria-label="关闭电台" title="关闭电台" @click="$emit('close')">✕</button></header>
<RadioBooth v-if="tab === 'home'"/>
<main><nav><button v-if="tab !== 'home' && !radio.job" @click="open(tab === 'confirm' ? 'direct' : 'home')">‹ {{ tab === 'confirm' ? '修改话题' : '选题台' }}</button><button v-if="tab !== 'archive' && !radio.job" class="library" @click="open('archive')">往期节目 · {{ radio.library.length }}</button></nav>
<ol v-if="tab !== 'archive' && tab !== 'feed' && tab !== 'home'" aria-label="节目制作步骤"><li v-for="(name,index) in ['选题','制作','收听']" :key="name" :aria-current="step === index ? 'step' : undefined">0{{ index+1 }}　{{ name }}</li></ol>
<div :key="tab" class="view">
<section v-if="tab === 'home'"><RadioIdeaChat :ideas="ideas" :busy="!!radio.job" :replying="radio.job === 'Nori 正在听'" @confirm="confirmIdea"/><button v-if="radio.resume" class="resume" @click="resume(radio.resume)">继续收听《{{ radio.resume.title }}》 · {{ clock(radio.resume.position) }}</button><button v-else-if="radio.selected" @click="tab='listen'">打开《{{ radio.selected.title }}》</button><div class="routes"><button :disabled="!!radio.job" @click="open('feed')">逛逛素材库</button></div><details><summary>我的兴趣 · {{ radio.interests.length }}</summary><button v-for="word in [...new Set([...sections,...radio.interests])]" :key="word" :aria-pressed="radio.interests.includes(word)" @click="radio.toggleInterest(word)">{{ word }}</button><form @submit.prevent="if (!radio.interests.includes(custom.trim())) radio.toggleInterest(custom); custom='' "><input v-model="custom" placeholder="自定义兴趣词" aria-label="自定义兴趣词" maxlength="120"/><button>关注</button></form></details></section>
<RadioFeed v-if="tab === 'feed'" :interests="radio.interests" @make="make" @source="emit('source',$event)" @follow="radio.toggleInterest" @direct="open('direct')"/>
<section v-if="tab === 'direct'"><h2>这期节目聊什么？</h2><form @submit.prevent="choose(radio.title)"><input v-model="radio.title" aria-label="节目话题" maxlength="180" placeholder="例如：游戏里的雨声"/><button class="primary" :disabled="!radio.title.trim() || !!radio.job">下一步</button></form><button :disabled="!radio.title.trim() || !!radio.job" @click="radio.discover(radio.title,true)">帮我缩小一点</button><div v-if="radio.cards.length" class="cards"><button v-for="card in radio.cards" :key="card" @click="choose(card)">{{ card }}　→</button></div></section>
<section v-if="tab === 'confirm'"><h2>{{ radio.title }}</h2><div class="options"><label>栏目<select v-model="radio.format"><option v-for="(_,name) in formats" :key="name">{{ name }}</option></select></label><label>时长<select v-model.number="radio.minutes"><option v-for="length in [3,8,15]" :key="length" :value="length">约 {{ length }} 分钟</option></select></label></div><label v-if="recent && !source"><input v-model="evergreen" type="checkbox"/>近期材料尚不能核验，改做常青话题</label><button class="primary" :disabled="!!radio.job || (recent && !source && !evergreen)" @click="produce">制作这期节目</button><button v-if="!radio.interests.includes(radio.title)" @click="radio.toggleInterest(radio.title)">以后多聊这个</button></section>
<section v-if="tab === 'studio'"><h2>{{ radio.title }}</h2><p>{{ radio.format }} · 约 {{ radio.minutes }} 分钟</p><details v-if="instructions && instructions.title === radio.title"><summary>先看稿件</summary><article v-for="part in instructions.chapters" :key="part.title"><strong>{{ part.title }}</strong><p>{{ part.text || '待写稿' }}</p></article></details><button v-if="!radio.job && instructions" @click="tab='listen'">打开节目</button></section>
<section v-if="tab === 'listen' && instructions"><div class="station"><span :class="{lit: radio.state === 'playing'}">● ON AIR</span><span>{{ radio.state === 'playing' ? '播出中' : radio.state === 'buffering' ? '缓冲中' : '待播' }}</span></div>
<h2>{{ instructions?.title || '今晚，听点什么？' }}</h2>
<p v-if="instructions.inspiration">{{ instructions.inspiration }}</p>
<button v-if="instructions.source?.url" data-external @click="emit('source',instructions.source.url)">本期来源 · {{ instructions.source.source }} · {{ new Date(instructions.source.published).toLocaleDateString() }} ↗</button>
<p v-if="instructions">{{ instructions.format }}{{ instructions.format === '小小剧场' ? ' · 虚构' : '' }} · 目标 {{ instructions.minutes }} 分钟<span v-if="ready"> · 实测 {{ clock(duration(instructions)) }}</span></p>
<div v-if="ready" class="dial"><i v-for="start in chapterStarts" :key="start" :style="{left: (instructions && duration(instructions) ? start / duration(instructions) * 100 : 0) + '%'}"></i><input aria-label="播放进度" type="range" min="0" :max="instructions ? duration(instructions) : 1" step="0.1" :disabled="!ready" :value="instructions?.position || 0" @change="radio.seek(Number(($event.target as HTMLInputElement).value))" /></div>
<div v-if="ready" class="transport"><button :disabled="!ready" aria-label="后退15秒" @click="radio.seek((instructions?.position || 0) - 15)">↶ 15 秒</button><button :disabled="!ready" @click="radio.active ? radio.pause() : radio.start()">{{ radio.active ? 'Ⅱ 暂停' : '▶ 播放' }}</button><output>{{ clock(instructions?.position || 0) }}</output></div>
<template v-if="instructions"><details><summary>章节与逐字稿</summary><article v-for="(chapter,index) in instructions.chapters" :key="index"><button :disabled="!ready" @click="radio.seek(chapterStarts[index])">{{ ready ? clock(chapterStarts[index]) : index + 1 }} · {{ chapter.title }}</button><p>{{ chapter.text || '待写稿' }}</p></article></details>
<button v-if="!ready && !radio.job" @click="radio.produce(instructions)">{{ instructions.chapters.some(chapter => !chapter.text) ? '继续写稿' : instructions.chapters.some(chapter => chapter.seconds) ? '重试本章并继续配音' : '用原稿补配音' }}</button></template>
</section>
<section v-if="tab === 'archive'"><p v-if="!radio.library.length">还没有保存的节目。</p><article v-for="item in radio.library" :key="item.id"><strong>{{ item.title }}</strong><p>{{ item.format }} · {{ item.minutes }} 分钟</p><button @click="radio.select(item); tab='listen'">打开</button><button v-if="item.chapters.every(part => part.seconds > 0)" @click="radio.select(item); tab='listen'; radio.start(0)">重播</button><button @click="radio.format=item.format; radio.minutes=item.minutes; choose(item.title)">同题新版</button><button :disabled="!!radio.job" @click="radio.remove(item)">删除</button></article></section>
</div><div role="status" aria-live="polite"><p v-if="radio.job">{{ radio.job }} <button @click="radio.cancel()">取消</button></p><p v-if="radio.message">{{ radio.message }}</p></div>
</main></section>
</template>
<style scoped src="./radioPage.css"></style>

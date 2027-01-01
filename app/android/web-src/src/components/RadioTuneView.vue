<script setup lang="ts">
import {computed, ref} from "vue"
import type {Topic} from "../services/radio/feed"
import {formatMeta, formats, minutePresets, planWeights, type Format, type Minutes} from "../services/radio/program"
import {tapePrompt, type Tape} from "../services/radio/materials"

const props = defineProps<{
	mode: "direct" | "confirm"
	title: string
	format: Format
	minutes: Minutes
	cards: string[]
	interests: string[]
	busy: boolean
	aiName: string
	voiceName: string
	draftNotice?: string
	source?: Topic
	collection?: Tape
}>()

const emit = defineEmits<{
	"update:title": [value: string]
	"update:format": [value: Format]
	"update:minutes": [value: Minutes]
	choose: [text: string]
	discover: [mood: string]
	produce: [textOnly?: boolean, pilot?: boolean]
	save: []
	toggleInterest: [word: string]
}>()

const evergreen = ref(false)
const formatNames = Object.keys(formats) as Format[]
const recent = computed(() => /最近|近期|这周|本周|今日|今天|新闻/.test(props.title))
const needsAck = computed(() => recent.value && !props.source && !props.collection?.segments.length)
const sources = computed(() => props.collection && tapePrompt(props.collection))
</script>

<template>
<section v-if="mode === 'direct'" class="direct-view">
	<span class="eyebrow">DIRECT TOPIC</span>
	<h2>这期节目聊什么？</h2>
	<form class="direct-form" @submit.prevent="emit('choose', title)">
		<input
			:value="title"
			aria-label="节目话题"
			maxlength="180"
			placeholder="例如：游戏里的雨声、深夜便利店的冷光…"
			@input="emit('update:title', ($event.target as HTMLInputElement).value)"
		/>
		<button class="primary" :disabled="!title.trim() || busy">下一步</button>
	</form>
	<button class="narrow-btn" :disabled="!title.trim() || busy" @click="emit('discover', title)">
		✦ 帮我缩小一点，生成两个具体切口
	</button>
	<div v-if="cards.length" class="cards">
		<button v-for="card in cards" :key="card" class="idea-card" @click="emit('choose', card)">
			<span>{{ card }}</span>
			<em>→</em>
		</button>
	</div>
</section>

<section v-else class="confirm-view">
	<span class="eyebrow">FREQUENCY TUNING</span>
	<h2>{{ title }}</h2>
	<div v-if="source" class="source-note">
		<p>选材来自 {{ source.source }} · {{ source.published.slice(0, 10) }}</p>
		<p>{{ source.summary || '此条仅有标题' }}</p>
		<p>确认后发送标题、摘要、来源名和发布日期。选材只代表当时的导语或摘录。</p>
	</div>
	<details v-if="sources" class="source-note" open>
		<summary>{{ sources.形式 }} · 核对发送材料</summary>
		<p v-for="(row, i) of sources.选材" :key="i">{{ i+1 }} · {{ row.出处 }} {{ row.原发布时间.slice(0, 10) }} · {{ row.标题 }}<br />
			{{ row.选段 }}<br /><span v-for="(text, j) in row.回复摘录" :key="j">回复 {{ j + 1 }} · {{ text }}<br /></span>
		</p>
		<p v-if="sources.附言">附言 · {{ sources.附言 }}</p>
		<p>上面的内容会发给文字模型。草稿和节目会在本机保存原始选材与附言。制作前会重新联网核对 V2EX 选段。</p>
	</details>

	<div class="channel-grid" role="radiogroup" aria-label="选择电台栏目">
		<button
			v-for="name in formatNames"
			:key="name"
			type="button"
			class="channel-card"
			:class="[`tone-${formatMeta[name].tone}`]"
			:aria-pressed="format === name"
			:disabled="collection?.mode === '小小剧场' && name !== '小小剧场'"
			@click="emit('update:format', name)"
		>
			<span class="ch-freq">{{ formatMeta[name].badge }} FM {{ formatMeta[name].freq }}</span>
			<strong>{{ name }}</strong>
			<small>{{ formatMeta[name].tagline }}</small>
		</button>
	</div>

	<div class="minute-grid" role="radiogroup" aria-label="选择节目时长">
		<button
			v-for="preset in minutePresets"
			:key="preset.value"
			type="button"
			class="minute-btn"
			:aria-pressed="minutes === preset.value"
			@click="emit('update:minutes', preset.value)"
		>
			<strong>约 {{ preset.label }}</strong>
			<small>{{ preset.desc }}</small>
		</button>
	</div>

	<label v-if="needsAck" class="evergreen-check">
		<input v-model="evergreen" type="checkbox" />
		<span>近期材料尚不能核验，改做常青话题</span>
	</label>

	<p class="source-note">将使用 {{ aiName }} 写稿。试播首章约 2 次文字请求，整期约 {{ 1 + planWeights(minutes).length }} 次，含大纲。续作复用已完成部分。试播和整期配音会将对应稿件送至已配置的 {{ voiceName }}，语音用量另计，重试可能增加用量。</p>
	<div v-if="collection && collection.mode !== '今日电台'" class="source-note">
		<button :disabled="busy" @click="emit('save')">保存选材、栏目和时长</button>
		<p v-if="draftNotice" role="status">{{ draftNotice }}</p>
	</div>
	<div class="confirm-actions">
		<button :disabled="busy || (needsAck && !evergreen)" @click="emit('produce', true)">只写稿</button>
		<button :disabled="busy || (needsAck && !evergreen)" @click="emit('produce', false, true)">先试播首章</button>
		<button class="primary" :disabled="busy || (needsAck && !evergreen)" @click="emit('produce')">
			制作这期节目
		</button>
		<button v-if="!interests.includes(title)" @click="emit('toggleInterest', title)">
			+ 以后多聊这个
		</button>
	</div>
</section>
</template>

<style scoped>
.source-note { font-size: 13px; color: var(--fg-2); line-height: 1.6; overflow-wrap: anywhere; }
.eyebrow {
	display: block;
	font: 600 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
	letter-spacing: 0.12em;
	color: var(--px-cyan);
	margin-bottom: 4px;
}
h2 {
	font: inherit;
	font-size: 22px;
	font-weight: 700;
	margin: 0 0 14px;
	overflow-wrap: anywhere;
}
button, input {
	font: inherit;
	box-sizing: border-box;
	max-width: 100%;
	color: var(--px-text);
	background: var(--px-panel);
	border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-ctl);
	padding: 9px 13px;
	min-height: 42px;
}
button { cursor: pointer; overflow-wrap: anywhere; }
button:disabled { opacity: 0.48; cursor: default; }
button.primary, button[aria-pressed="true"] {
	background: var(--px-cyan);
	border-color: var(--px-cyan);
	color: var(--px-bg);
	font-weight: 600;
}
.direct-form { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0 12px; }
.direct-form input { flex: 1; min-width: 140px; }
.narrow-btn {
	width: 100%;
	border-color: var(--px-cyan);
	color: var(--px-cyan);
	background: color-mix(in srgb, var(--px-cyan) 8%, var(--px-panel));
}
.cards { display: grid; gap: 8px; margin-top: 12px; }
.idea-card {
	display: flex; justify-content: space-between; align-items: center;
	text-align: left; padding: 12px 14px; border-radius: var(--ui-radius-card);
}
.idea-card em { font-style: normal; color: var(--px-cyan); }
.channel-grid {
	display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 8px; margin-bottom: 12px;
}
.channel-card {
	display: flex; flex-direction: column; gap: 4px; text-align: left;
	padding: 12px; border-radius: var(--ui-radius-card);
}
.channel-card .ch-freq {
	font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	color: var(--px-cyan);
}
.channel-card strong { font-size: 15px; }
.channel-card small { font-size: 11px; line-height: 1.4; color: var(--px-grey); }
.channel-card[aria-pressed="true"] .ch-freq,
.channel-card[aria-pressed="true"] small { color: var(--px-bg); opacity: 0.85; }
.minute-grid {
	display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 8px; margin-bottom: 14px;
}
.minute-btn {
	display: flex; flex-direction: column; align-items: center; gap: 2px;
	padding: 10px 8px; border-radius: var(--ui-radius-card);
}
.minute-btn small { font-size: 11px; color: var(--px-grey); }
.minute-btn[aria-pressed="true"] small { color: var(--px-bg); opacity: 0.85; }
.evergreen-check {
	display: flex; align-items: center; gap: 8px;
	font-size: 13px; color: var(--px-amber); margin: 0 0 12px;
}
.evergreen-check input { min-height: auto; padding: 0; }
.confirm-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.confirm-actions .primary { flex: 1; }
@media (max-width: 420px) {
	.channel-grid { grid-template-columns: 1fr; }
}
</style>

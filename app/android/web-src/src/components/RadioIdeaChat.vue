<script setup lang="ts">
import {computed, nextTick, ref, watch, type UnwrapNestedRefs} from "vue"
import type {useRadioIdeas} from "../composables/useRadioIdeas"
import {bubbleSegments, bubbleText} from "../services/chat/bubbles"
import {formatMeta, formats, minutePresets, planWeights, sparkPrompts, timeSlotLabel, type Format, type Minutes} from "../services/radio/program"

const props = defineProps<{
	ideas: UnwrapNestedRefs<ReturnType<typeof useRadioIdeas>>
	aiName: string
	voiceName: string
	busy: boolean
	replying: boolean
	format: Format
	minutes: Minutes
}>()

const emit = defineEmits<{
	confirm: [textOnly?: boolean, pilot?: boolean]
	"update:format": [value: Format]
	"update:minutes": [value: Minutes]
}>()

const log = ref<HTMLElement>()
const inputEl = ref<HTMLInputElement>()
const openingLine = computed(() => timeSlotLabel().greeting)
const sparks = computed(() => sparkPrompts())
const formatNames = Object.keys(formats) as Format[]

const pickSpark = (text: string) => {
	if (props.busy) return
	props.ideas.draft = text
	void nextTick(() => inputEl.value?.focus())
}

watch([() => props.ideas.turns.length, () => props.replying], async () => {
	await nextTick()
	if (log.value) log.value.scrollTop = log.value.scrollHeight
})
</script>

<template>
<section class="idea-chat" aria-label="灵感对话">
	<div class="idea-head">
		<div>
			<span class="eyebrow">IDEATION BOOTH</span>
			<h2>和 Nori 聊聊</h2>
		</div>
		<span v-if="ideas.turns.length" class="turn-pill">{{ Math.ceil(ideas.turns.length / 2) }} 轮对话</span>
	</div>

	<div ref="log" class="idea-log" role="log" aria-label="灵感对话记录">
		<div class="bubble-wrap assistant" aria-label="Nori">
			<div class="bubble">{{ openingLine }}</div>
		</div>
		<div v-for="(turn, index) in ideas.turns" :key="index" class="bubble-wrap" :class="turn.speaker === '我' ? 'user' : 'assistant'" :aria-label="turn.speaker">
			<div v-for="(part, partIndex) in turn.speaker === '我' ? [turn.text] : bubbleSegments(turn.text)" :key="partIndex" class="bubble">{{ bubbleText(part) }}</div>
		</div>
		<div v-if="replying" class="bubble-wrap assistant" aria-label="Nori 正在回复">
			<div class="bubble typing sea-dots"><span></span><span></span><span></span></div>
		</div>
	</div>

	<div v-if="!ideas.turns.length && !ideas.proposal" class="sparks" aria-label="灵感引子">
		<span class="sparks-label">试试这样开场</span>
		<div class="spark-list">
			<button v-for="prompt in sparks" :key="prompt" type="button" class="spark-chip" :disabled="busy" @click="pickSpark(prompt)">✦ {{ prompt }}</button>
		</div>
	</div>

	<form class="chat-input" @submit.prevent="ideas.reply()">
		<input ref="inputEl" aria-label="聊聊你的想法" v-model="ideas.draft" maxlength="800" placeholder="说说此刻脑海里的画面或小事…" />
		<button class="send" :disabled="busy || (!ideas.draft.trim() && ideas.turns[ideas.turns.length - 1]?.speaker !== '我')">
			{{ !busy && !ideas.draft.trim() && ideas.turns[ideas.turns.length - 1]?.speaker === '我' ? '重试回复' : '发送' }}
		</button>
	</form>

	<button v-if="ideas.turns.length && !ideas.proposal" class="summarize-btn" :disabled="busy || !!ideas.draft.trim()" @click="ideas.summarize">
		✦ 整理成电台话题
	</button>

	<section v-if="ideas.proposal" class="proposal" aria-label="节目提案">
		<div class="proposal-head">
			<span class="eyebrow">PROGRAM BRIEF</span>
			<h3>我们聊出的主题</h3>
		</div>
		<label class="field">
			<span>节目标题</span>
			<input v-model="ideas.proposal.title" maxlength="120" />
		</label>
		<label class="field">
			<span>想聊的角度</span>
			<textarea v-model="ideas.proposal.summary" rows="3" maxlength="600" />
		</label>

		<fieldset class="proposal-tune">
			<legend>调谐频道与时长</legend>
			<div class="tune-formats">
				<label v-for="name in formatNames" :key="name" class="tune-chip" :class="[`tone-${formatMeta[name].tone}`, {selected: format === name}]">
					<input type="radio" name="idea-format" :value="name" :checked="format === name" @change="emit('update:format', name)" />
					<span class="tune-freq">{{ formatMeta[name].badge }} {{ formatMeta[name].freq }}</span>
					<strong>{{ name }}</strong>
				</label>
			</div>
			<div class="tune-minutes">
				<label v-for="preset in minutePresets" :key="preset.value" class="minute-chip" :class="{selected: minutes === preset.value}">
					<input type="radio" name="idea-minutes" :value="preset.value" :checked="minutes === preset.value" @change="emit('update:minutes', preset.value)" />
					<strong>{{ preset.label }}</strong>
					<small>{{ preset.desc }}</small>
				</label>
			</div>
		</fieldset>

		<small>标题和上面的角度将送至 {{ aiName }}。整期约 {{ 1 + planWeights(minutes).length }} 次文字请求，首章约 2 次。试播和整期配音会将对应稿件送至已配置的 {{ voiceName }}，语音用量另计。</small>
		<div class="proposal-actions">
			<button class="confirm-btn" :disabled="busy || !!ideas.draft.trim() || !ideas.proposal.title.trim() || !ideas.proposal.summary.trim()" @click="$emit('confirm')">
				确认主题并制作
			</button>
			<button :disabled="busy || !!ideas.draft.trim() || !ideas.proposal.title.trim() || !ideas.proposal.summary.trim()" @click="emit('confirm', true)">只写稿</button>
			<button :disabled="busy || !!ideas.draft.trim() || !ideas.proposal.title.trim() || !ideas.proposal.summary.trim()" @click="emit('confirm', false, true)">先试播首章</button>
			<button type="button" class="reset-btn" :disabled="busy" @click="ideas.proposal = undefined">继续补充</button>
		</div>
	</section>
</section>
</template>

<style scoped lang="less">
@import "../assets/style/chat-bubbles.less";

.idea-chat {
	padding: 8px 0 14px;
}
.idea-head {
	display: flex;
	align-items: flex-end;
	justify-content: space-between;
	gap: 12px;
	margin-bottom: 10px;
}
.eyebrow {
	display: block;
	font: 600 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
	letter-spacing: 0.12em;
	color: var(--px-cyan);
	margin-bottom: 3px;
}
.idea-head h2 {
	font-size: 20px;
	margin: 0;
}
.turn-pill {
	font-size: 11px;
	color: var(--px-grey);
	background: var(--px-panel);
	border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-pill);
	padding: 3px 9px;
}
.idea-log {
	display: flex;
	flex-direction: column;
	gap: 8px;
	padding: 10px 6px;
	max-height: 30dvh;
	overflow-y: auto;
	overscroll-behavior: contain;
	background: color-mix(in srgb, var(--px-panel) 55%, transparent);
	border: 1px solid var(--ui-line-c-soft);
	border-radius: var(--ui-radius-card);
}
.sparks {
	margin: 10px 0 4px;
}
.sparks-label {
	display: block;
	font-size: 11px;
	color: var(--px-grey);
	margin-bottom: 6px;
}
.spark-list {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}
.spark-chip {
	font: inherit;
	font-size: 12px;
	color: var(--px-text);
	background: var(--px-panel);
	border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-pill);
	padding: 6px 11px;
	cursor: pointer;
	text-align: left;
	transition: border-color 0.15s ease, background 0.15s ease;
}
.spark-chip:not(:disabled):hover {
	border-color: var(--px-cyan);
	background: var(--px-panel-2);
}
.spark-chip:disabled {
	opacity: 0.5;
}
.chat-input {
	margin: 10px 0;
}
.idea-chat input {
	flex: 1;
	min-width: 0;
}
.summarize-btn {
	width: 100%;
	font: inherit;
	font-weight: 600;
	color: var(--px-cyan);
	background: color-mix(in srgb, var(--px-cyan) 12%, var(--px-panel));
	border: 1px solid var(--px-cyan);
	border-radius: var(--ui-radius-ctl);
	min-height: 44px;
	padding: 10px 14px;
	cursor: pointer;
}
.summarize-btn:disabled {
	opacity: 0.45;
	cursor: default;
}
.proposal {
	margin-top: 12px;
	padding: 14px;
	background: var(--px-panel);
	border: 1px solid var(--px-cyan);
	border-radius: var(--ui-radius-card);
	box-shadow: var(--ui-shadow);
}
.proposal-head h3 {
	margin: 0 0 10px;
	font-size: 17px;
}
.field {
	display: block;
	margin: 8px 0;
}
.field span {
	display: block;
	font-size: 12px;
	color: var(--px-grey);
	margin-bottom: 4px;
}
.field input,
.field textarea {
	display: block;
	width: 100%;
	font: inherit;
	color: var(--px-text);
	background: var(--px-bg);
	border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-ctl);
	padding: 9px 11px;
	box-sizing: border-box;
}
.proposal-tune {
	border: 0;
	padding: 0;
	margin: 12px 0;
}
.proposal-tune legend {
	font-size: 12px;
	color: var(--px-grey);
	margin-bottom: 8px;
}
.tune-formats {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 6px;
	margin-bottom: 8px;
}
.tune-chip,
.minute-chip {
	position: relative;
	display: flex;
	flex-direction: column;
	gap: 2px;
	padding: 8px 10px;
	background: var(--px-bg);
	border: 1px solid var(--ui-line-c);
	border-radius: var(--ui-radius-ctl);
	cursor: pointer;
	user-select: none;
}
.tune-chip input,
.minute-chip input {
	position: absolute;
	opacity: 0;
	pointer-events: none;
}
.tune-freq {
	font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
	color: var(--px-grey);
}
.tune-chip strong,
.minute-chip strong {
	font-size: 13px;
}
.tune-chip.selected,
.minute-chip.selected {
	border-color: var(--px-cyan);
	background: color-mix(in srgb, var(--px-cyan) 14%, var(--px-bg));
}
.tune-chip.selected .tune-freq {
	color: var(--px-cyan);
}
.tune-minutes {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 6px;
}
.minute-chip {
	align-items: center;
	text-align: center;
}
.minute-chip small {
	font-size: 11px;
	color: var(--px-grey);
}
.proposal-actions {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-top: 12px;
}
.confirm-btn {
	flex: 1;
	font: inherit;
	font-weight: 700;
	min-height: 44px;
	padding: 10px 14px;
	border-radius: var(--ui-radius-ctl);
	border: 1px solid var(--px-cyan);
	background: var(--px-cyan);
	color: var(--px-bg);
	cursor: pointer;
}
.reset-btn {
	font: inherit;
	min-height: 44px;
	padding: 10px 12px;
	border-radius: var(--ui-radius-ctl);
	border: 1px solid var(--ui-line-c);
	background: transparent;
	color: var(--px-grey);
	cursor: pointer;
}
.confirm-btn:disabled,
.reset-btn:disabled {
	opacity: 0.45;
	cursor: default;
}
</style>

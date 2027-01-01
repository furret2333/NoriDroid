<script setup lang="ts">
import {ref, watch} from "vue"
import type {ChatControls} from "../composables/useChatControls"
import {styleNames} from "../services/chat/replyStyle"

const props = defineProps<{tools: ChatControls; draft: string; busy: boolean}>()
const emit = defineEmits<{retry: []}>()
const scope = ref<"once" | "session">("once")
watch(() => props.tools.menu, menu => { if (menu === "style") scope.value = "once" })
</script>

<template>
	<div class="composer-controls" @keydown.esc.stop="tools.menu = ''">
		<div v-if="tools.recovered || tools.current !== 'natural' || tools.session !== 'natural' || tools.quote || tools.resumed" class="control-row">
			<button v-if="tools.recovered" type="button" @click="tools.menu = 'draft'">预览旧草稿</button>
			<button v-if="tools.resumed" type="button" @click="tools.resumed = undefined; tools.persist()">来自接续留言 · 取消关联</button>
			<button v-if="tools.current !== 'natural' || tools.session !== 'natural'" type="button" @click="tools.menu = 'style'">
				{{ tools.label }}{{ tools.silent ? '' : tools.once ? ' · 单条' : ' · 会话' }}
			</button>
			<template v-if="tools.quote">
				<span class="quote-source">引用 Nori · {{ new Date(tools.quote.ts).toLocaleDateString() }}　{{ tools.quote.text }}</span>
				<button type="button" @click="tools.quote = undefined">移除引用</button>
			</template>
		</div>
		<div v-if="tools.error" class="control-row" role="alert">
			<span>{{ tools.error }}</span>
			<button v-if="draft" type="button" @click="tools.copy(draft)">复制草稿</button>
			<button type="button" @click="tools.error = ''">关闭</button>
		</div>
		<div v-if="tools.saveFailure" class="control-row" role="alert">
			<span>{{ tools.saveFailure }}</span>
			<button type="button" @click="emit('retry')">重试发送</button>
			<button type="button" @click="tools.copy(draft)">复制</button>
		</div>
		<div v-if="tools.menu" class="control-sheet" role="dialog" aria-label="聊天工具">
			<div class="control-row">
				<strong>{{ tools.menu === 'style' ? '回应方式' : '未发送的草稿' }}</strong>
				<button type="button" aria-label="关闭聊天工具" @click="tools.menu = ''">关闭</button>
			</div>
			<template v-if="tools.menu === 'style'">
				<div class="control-row">
					<button type="button" :aria-pressed="scope === 'once'" @click="scope = 'once'">仅这一条</button>
					<button type="button" :aria-pressed="scope === 'session'" @click="scope = 'session'">这段对话</button>
				</div>
				<div class="control-row">
					<button v-for="(label, mode) in styleNames" :key="mode" type="button" :aria-pressed="tools.current === mode"
						:disabled="tools.silent" @click="tools.choose(mode, scope)">{{ label }}</button>
				</div>
				<p>「安静陪我」只做动作，不回复文字。两窗安静会暂停主界面和悬浮窗的回复与朗读，排队项可手动撤回。</p>
				<button type="button" @click="tools.setSilent(!tools.silent)">{{ tools.silent ? '恢复两窗回复与朗读' : '暂停两窗回复与朗读' }}</button>
			</template>
			<template v-else-if="tools.menu === 'draft'">
				<p class="recovery">{{ tools.recovered }}</p>
				<p>只恢复文字，图片和引用需要重新选择。</p>
				<div class="control-row">
					<button type="button" @click="tools.restore('restore')">{{ draft ? '替换当前输入' : '恢复草稿' }}</button>
					<button v-if="draft" type="button" @click="tools.restore('append')">追加到当前输入</button>
					<button type="button" @click="tools.restore('drop')">丢弃旧草稿</button>
				</div>
			</template>
		</div>
	</div>
</template>

<style scoped>
.composer-controls { flex-shrink: 0; color: #e6f4ff; font-size: 13px; overflow-wrap: anywhere; }
.control-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: 3px 6px; }
.control-row > span { flex: 1 1 100px; min-width: 0; }
.control-row strong { margin-right: auto; }
.quote-source { text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.control-sheet { position: absolute; bottom: 4px; left: 4px; right: 4px; z-index: 8; max-height: min(52dvh, 390px); overflow: auto; padding: 10px; border-radius: 14px; background: #152539; box-shadow: 0 3px 18px #01132188; }
.control-sheet p { color: #bfcedf; line-height: 1.55; margin: 8px; }
.control-sheet label { display: grid; grid-template-columns: 7em 1fr; gap: 6px; align-items: center; padding: 4px; }
.control-sheet input { min-width: 0; padding: 6px; border-radius: 6px; border: 1px solid #ffffff36; color: white; background: #0c192a; }
.recovery { white-space: pre-wrap; user-select: text; }
button { min-height: 40px; border-radius: 9px; padding: 4px 8px; border: 1px solid #b2d8ff2b; background: #79b9fa1c; color: inherit; }
button[aria-pressed="true"] { border-color: #9adeff; color: #9adeff; }
button:disabled { opacity: .48; }
</style>

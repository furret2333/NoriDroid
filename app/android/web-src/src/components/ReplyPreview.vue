<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref, watch} from "vue"
const props = defineProps<{text: string; source?: string}>()
const body = ref<HTMLElement>()
const clipped = ref(false)
let observer: ResizeObserver | undefined
let frame = 0
function measure() {
	if (frame) return
	frame = requestAnimationFrame(() => {
		frame = 0
		const el = body.value
		clipped.value = !!el && el.scrollHeight > el.clientHeight + 1
	})
}
watch(() => props.text, measure, {flush: "post"})
onMounted(() => {
	measure()
	if (body.value && typeof ResizeObserver !== "undefined") {
		observer = new ResizeObserver(measure)
		observer.observe(body.value)
	}
})
onBeforeUnmount(() => { observer?.disconnect(); cancelAnimationFrame(frame) })
</script>

<template>
	<button type="button" title="展开聊天记录">
		<span ref="body" class="excerpt" :data-goal-reply-id="source">{{ text }}</span>
		<span v-if="clipped" class="expand">展开全文</span>
	</button>
</template>

<style scoped>
button { color: inherit; text-align: inherit; max-width: 100%; pointer-events: auto; }
.excerpt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; }
.expand { display: block; padding-top: 5px; font-size: 13px; color: #95ecde; }
</style>

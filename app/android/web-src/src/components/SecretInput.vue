<template>
	<span class="secret-field">
		<input v-model.trim="value" :type="visible ? 'text' : 'password'" :aria-label="label" :placeholder="placeholder"
			autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
		<button class="mini" type="button" :aria-pressed="visible" :aria-label="(visible ? '隐藏' : '查看') + label"
			@click="toggle">{{ visible ? '隐藏' : '查看' }}</button>
	</span>
</template>

<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref} from "vue"

defineProps<{label: string; placeholder?: string}>()
const value = defineModel<string>({required: true})
const visible = ref(false)
let timer: number | undefined
function hide() {
	window.clearTimeout(timer)
	visible.value = false
}
function toggle() {
	if (visible.value) return hide()
	if (document.hidden || window.__noriAppPaused) return
	visible.value = true
	timer = window.setTimeout(hide, 8000)
}
const events = ["pagehide", "blur", "nori-app-pause", "orientationchange"]
onMounted(() => {
	document.addEventListener("visibilitychange", hide)
	for (const event of events) window.addEventListener(event, hide)
})
onBeforeUnmount(() => {
	hide()
	document.removeEventListener("visibilitychange", hide)
	for (const event of events) window.removeEventListener(event, hide)
})
</script>

<style scoped>
.secret-field { display: flex; align-items: stretch; gap: 6px; min-width: 0; }
input, button {
	box-sizing: border-box; min-height: 40px; font-size: 14px; padding: 8px 10px;
	color: var(--fg); background: var(--px-panel); border: 1px solid var(--line-strong); border-radius: var(--ui-radius-ctl);
}
input { min-width: 0; flex: 1; }
button { color: var(--accent); }
</style>

<script setup lang="ts">
defineEmits<{resume: []}>()
</script>
<template>
	<div class="audio-interruption" role="status" @pointerdown.stop>
		<span>声音已中断，节目和背景音乐需手动续播。</span>
		<button type="button" @click="$emit('resume')">恢复声音</button>
	</div>
</template>
<style scoped>
.audio-interruption {
	position: fixed;
	z-index: 145;
	top: calc(env(safe-area-inset-top, 0px) + 52px);
	left: 50%;
	transform: translateX(-50%);
	display: flex;
	align-items: center;
	gap: 10px;
	width: max-content;
	max-width: calc(100vw - 32px);
	padding: 8px 12px;
	box-sizing: border-box;
	background: var(--px-panel, #142634);
	color: var(--px-text, #fff);
	border: 1px solid var(--px-cyan, #6ce1ea);
	border-radius: var(--ui-radius-card, 12px);
	font-size: 13px;
	line-height: 1.5;
}
button {
	flex: none;
	font: inherit;
	color: var(--px-cyan, #6ce1ea);
	padding: 8px;
	background: transparent;
	border: 1px solid currentColor;
	border-radius: var(--ui-radius-ctl, 8px);
}
</style>

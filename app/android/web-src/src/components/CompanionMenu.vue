<template>
	<nav class="destinations" :aria-label="study ? '陪学' : '回忆'">
		<template v-if="study">
			<button v-if="active" class="primary" @click="emit('open', 'pomo')">
				{{ active }}<small>查看当前计时与控制</small>
			</button>
			<button class="room" @click="emit('room', false)">
				先坐一会儿<small>深海自习室 · 暂停电台与朗读</small>
			</button>
			<button v-if="!active" @click="emit('room', true)">陪我五分钟<small>进入自习室并开始计时</small></button>
			<template v-if="!active">
				<h3>只计时 · 不进房间</h3>
				<button :disabled="busy" @click="emit('free')">正向计时<small>保持当前收听，不开启专注静音</small></button>
				<button :disabled="busy" @click="emit('quick')">专注 25 分钟<small v-if="mute">按专注偏好暂停背景音与电台</small></button>
				<button @click="emit('open', 'pomo')">自定义时长</button>
				<button @click="emit('goal')">从聊天带入目标</button>
			</template>
			<button :disabled="busy" @click="emit('stats')">查看专注记录</button>
		</template>
		<template v-else>
			<button @click="emit('open', 'diary')">心情日记<small>她写下的日子</small></button>
			<button class="gold" @click="emit('bookmarks')">珍藏语录<small>我收藏的话</small></button>
			<button @click="emit('open', 'memories')">Nori 的记忆<small>她记得的我 · 查看与纠错</small></button>
		</template>
	</nav>
</template>

<script setup lang="ts">
defineProps<{study: boolean; active: string; busy: boolean; mute: boolean}>()
const emit = defineEmits<{
	open: [panel: "pomo" | "diary" | "memories"]
	room: [five: boolean]
	free: []; quick: []; stats: []; goal: []; bookmarks: []
}>()
</script>

<style scoped>
.destinations { display: grid; gap: 4px; padding: 4px 0 18px; }
button { position: relative; text-align: left; min-height: 48px; padding: 13px 32px 13px 14px; font-size: 16px; color: var(--fg); background: transparent; border-bottom: 1px solid var(--line-soft); }
button::after { content: ""; position: absolute; right: 16px; top: 46%; width: 7px; height: 7px; border: solid var(--accent); border-width: 1px 1px 0 0; transform: rotate(45deg); }
small, h3 { display: block; margin: 6px 0 0; font-size: 13px; color: var(--fg-2); }
h3 { margin: 16px 14px 0; }
.room { background: linear-gradient(90deg,#0e263bf5, #0e263b66),url('../assets/study-room.jpg') center 52% / cover; padding-block: 24px; border-radius: var(--ui-radius-ctl); }
.primary, h3 { color: var(--accent); }
.gold { color: #ffda95; }
</style>

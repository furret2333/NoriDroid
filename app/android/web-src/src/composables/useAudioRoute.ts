import {onBeforeUnmount, onMounted, ref, watch} from "vue"
import {setSpeechPlaybackAllowed, stop as stopSpeech} from "../services/tts"

declare global {
	interface Window {
		NoriAudioFocus?: {audible(playing: boolean): boolean | void}
	}
}

interface AudioRouteOptions {
	audible: () => boolean
	silent: () => boolean
	studyOpen?: () => boolean
	pending?: () => boolean
	hold?: () => void
	apply?: () => void
}

// 每个 WebView 只有一个系统焦点。只观察现有语音回调的状态，不覆盖 onSpeakingChange。
export function useAudioRoute(options: AudioRouteOptions) {
	const interrupted = ref(false)
	const blocked = () => interrupted.value || options.silent() || !!options.studyOpen?.()
	const allowed = () => !blocked() && !document.hidden && !window.__noriAppPaused
	let held = false
	let mounted = false

	const release = () => {
		if (!held) return
		held = false
		try { window.NoriAudioFocus?.audible(false) } catch { /* Activity 已退出 */ }
	}
	const stop = () => {
		// 先设定音乐保持暂停，再停电台。电台状态同步触发的安静模式重评估不能抢先恢复背景音乐。
		options.hold?.()
		stopSpeech()
		release()
	}
	const interrupt = () => {
		if (!mounted || interrupted.value || (!held && !options.audible() && !options.pending?.())) return
		interrupted.value = true
		stop()
		options.apply?.()
	}
	const resume = () => {
		if (!mounted || options.silent() || options.studyOpen?.() || document.hidden || window.__noriAppPaused) return
		interrupted.value = false
		options.apply?.()
	}
	const sync = () => {
		if (!mounted) return
		if (!options.audible()) { release(); return }
		if (!allowed()) { stop(); return }
		if (held) return
		held = true
		try {
			if (window.NoriAudioFocus?.audible(true) === false) interrupt()
		} catch { interrupt() }
	}

	onMounted(() => {
		mounted = true
		window.addEventListener("nori-audio-interrupted", interrupt)
		setSpeechPlaybackAllowed(allowed)
		// 挂载后才读依赖。首次恢复番茄钟、安静模式和 BGM 的次序仍由主窗编排。
		watch(options.audible, sync, {flush: "sync"})
		watch(options.silent, silent => {
			if (silent) stop()
			options.apply?.()
		}, {flush: "sync"})
		sync()
	})
	onBeforeUnmount(() => {
		mounted = false
		window.removeEventListener("nori-audio-interrupted", interrupt)
		setSpeechPlaybackAllowed(undefined)
		release()
	})
	return {interrupted, blocked, resume}
}

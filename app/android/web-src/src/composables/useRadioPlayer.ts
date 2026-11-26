import {computed, ref, type Ref} from "vue"
import {duration, type Episode} from "../services/radio/program"
import {loadAudio, saveEpisode} from "../services/radio/library"

export const useRadioPlayer = (selected: Ref<Episode | undefined>, volume: () => number, report: (message: string) => void, beforePlay: () => void) => {
	const state = ref<"paused" | "buffering" | "playing">("paused")
	const active = computed(() => state.value !== "paused")
	let audio: HTMLAudioElement | undefined
	let url = ""
	let sequence = 0
	let checkpoint = 0
	const save = (episode: Episode) => { void saveEpisode(episode).catch(() => report("播放位置未能保存")) }
	const release = () => {
		sequence++
		if (audio) {
			audio.onended = audio.onplaying = audio.onwaiting = audio.ontimeupdate = audio.onloadedmetadata = audio.onerror = audio.onpause = null
			audio.pause(); audio.removeAttribute("src"); audio.load(); audio = undefined
		}
		if (url) { URL.revokeObjectURL(url); url = "" }
	}
	const pause = () => {
		if (active.value && selected.value) { audio?.ontimeupdate?.call(audio, new Event("timeupdate")); save(selected.value) }
		release(); state.value = "paused"
	}
	const start = async (position?: number) => {
		const episode = selected.value
		if (!episode || !episode.chapters.length || episode.chapters.some(chapter => !chapter.seconds) || document.hidden || window.__noriAppPaused) return
		release()
		const ticket = sequence
		const total = duration(episode)
		const target = Math.max(0, position ?? episode.position)
		episode.position = target >= total ? 0 : target
		episode.lastHeard = Date.now()
		state.value = "buffering"
		beforePlay()
		let offset = 0
		const index = episode.chapters.findIndex(chapter => {
			if (offset + chapter.seconds > episode.position) return true
			offset += chapter.seconds; return false
		})
		try {
			const blob = await loadAudio(episode.id, index)
			if (ticket !== sequence) return
			if (!blob) throw Error("未找到本章的本机音频")
			url = URL.createObjectURL(blob)
			const media = new Audio()
			audio = media
			media.volume = Math.min(1, Math.max(0, volume()))
			media.onplaying = () => { state.value = "playing" }
			media.onwaiting = () => { state.value = "buffering" }
			media.onpause = () => { if (!media.ended) pause() }
			media.ontimeupdate = () => {
				episode.position = Math.min(total, offset + media.currentTime)
				if (Date.now() - checkpoint > 3000) { checkpoint = Date.now(); save(episode) }
			}
			media.onended = () => {
				if (index + 1 < episode.chapters.length) void start(offset + episode.chapters[index].seconds)
				else { release(); state.value = "paused"; episode.position = total; save(episode) }
			}
			media.onerror = () => { pause(); report("音频无法解码") }
			media.onloadedmetadata = () => { media.currentTime = Math.max(0, episode.position - offset) }
			media.src = url
			await media.play()
		} catch (error) { if (ticket === sequence) { pause(); report(error instanceof Error ? error.message : "未能播放") } }
	}
	const seek = (position: number) => {
		const episode = selected.value
		if (!episode) return
		const target = Math.max(0, Math.min(duration(episode), position))
		if (active.value && target < duration(episode)) void start(target)
		else { pause(); episode.position = target; save(episode) }
	}
	return {state, active, start, pause, seek}
}

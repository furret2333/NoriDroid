import {computed, ref, watch, onBeforeUnmount, getCurrentInstance, type Ref} from "vue"
import {chapterIndexAt, chapterStartOffsets, duration, isEpisodeReady, type Episode} from "../services/radio/program"
import {loadAudio, saveEpisode} from "../services/radio/library"

// Only App.vue binds the native button. A delayed click cannot pause a newer track.
export function bindFloatRadio(player: {readonly state: string; pause(): void}, enabled: () => boolean) {
	const host = window as Window & {NoriRadioControl?: {playing(ticket: number): void}; __noriPauseRadio?: (ticket: number) => void}
	const control = host.NoriRadioControl
	if (!control) return
	let current = 0
	host.__noriPauseRadio = ticket => {
		if (current === ticket && player.state === "playing" && enabled()) player.pause()
	}
	const stop = watch(() => player.state === "playing" && enabled(), playing => {
		current++
		control.playing(playing ? current : 0)
	}, {flush: "sync"})
	const release = () => {
		stop()
		delete host.__noriPauseRadio
		control.playing(0)
	}
	if (getCurrentInstance()) onBeforeUnmount(release)
	return release
}

export type PlaybackRate = 0.75 | 1 | 1.25 | 1.5
export type SleepMode = "off" | 15 | 30 | "chapter"

const RATES: PlaybackRate[] = [0.75, 1, 1.25, 1.5]
const SLEEP_MODES: SleepMode[] = ["off", 15, 30, "chapter"]
const RATE_KEY = "radio.rate.v1"

const loadSavedRate = (): PlaybackRate => {
	try {
		const raw = Number(localStorage.getItem(RATE_KEY))
		if (RATES.includes(raw as PlaybackRate)) return raw as PlaybackRate
	} catch { /* ignore storage errors */ }
	return 1
}

export const useRadioPlayer = (
	selected: Ref<Episode | undefined>,
	volume: () => number,
	report: (message: string) => void,
	beforePlay: () => void,
	quiet: () => boolean = () => false,
) => {
	const state = ref<"paused" | "buffering" | "playing">("paused")
	const active = computed(() => state.value !== "paused")
	const previewing = ref(false)
	const rate = ref<PlaybackRate>(loadSavedRate())
	const sleepMode = ref<SleepMode>("off")
	const sleepLeft = ref(0)

	const chapterStarts = computed(() => chapterStartOffsets(selected.value))
	const chapterIndex = computed(() => chapterIndexAt(selected.value, selected.value?.position || 0))
	const currentChapter = computed(() => {
		const episode = selected.value
		const index = chapterIndex.value
		return episode && index >= 0 ? episode.chapters[index] : undefined
	})

	let audio: HTMLAudioElement | undefined
	let clip: AbortController | undefined
	let url = ""
	let sequence = 0
	let checkpoint = 0
	let sleepTimer: ReturnType<typeof setInterval> | undefined

	const clearSleepTimer = () => {
		if (sleepTimer !== undefined) {
			clearInterval(sleepTimer)
			sleepTimer = undefined
		}
	}

	const baseVolume = () => Math.min(1, Math.max(0, volume()))
	const save = (episode: Episode) => { void saveEpisode(episode).catch(() => report("播放位置未能保存")) }

	const release = () => {
		sequence++
		clip?.abort()
		clip = undefined
		previewing.value = false
		clearSleepTimer()
		if (audio) {
			audio.onended = audio.onplaying = audio.onwaiting = audio.ontimeupdate = audio.onloadedmetadata = audio.onerror = audio.onpause = null
			audio.pause()
			audio.removeAttribute("src")
			audio.load()
			audio = undefined
		}
		if (url) {
			URL.revokeObjectURL(url)
			url = ""
		}
	}

	const pause = () => {
		if (active.value && selected.value && !previewing.value) {
			audio?.ontimeupdate?.call(audio, new Event("timeupdate"))
			save(selected.value)
		}
		release()
		state.value = "paused"
	}

	// 短评和正式节目共用播放器。临时片段不写入节目档案，也不改动续听位置。
	async function playClip(create: (signal: AbortSignal) => Promise<Blob>, canPlay: () => boolean, fail: (reason: string) => void,
		options?: {ended?: () => void; offset?: number; position?: (seconds: number) => void}) {
		if (!canPlay()) return
		pause()
		beforePlay()
		const request = clip = new AbortController()
		previewing.value = true
		state.value = "buffering"
		try {
			const blob = await create(request.signal)
			if (request.signal.aborted) return
			if (!canPlay()) { pause(); return }
			url = URL.createObjectURL(blob)
			const media = audio = new Audio()
			media.muted = !!window.NoriAudioFocus
			media.volume = baseVolume()
			media.onplaying = () => {
				if (request.signal.aborted) return
				if (!canPlay()) pause()
				else {
					state.value = "playing"
					if (!request.signal.aborted) media.muted = false
				}
			}
			media.onloadedmetadata = () => {
				if (options?.offset && !request.signal.aborted && options.offset < media.duration) media.currentTime = options.offset
			}
			media.ontimeupdate = () => { if (!request.signal.aborted) options?.position?.(media.currentTime) }
			media.onpause = () => { if (!media.ended && !request.signal.aborted) pause() }
			media.onended = () => {
				if (request.signal.aborted) return
				pause()
				if (canPlay()) options?.ended?.()
			}
			media.onerror = () => {
				if (request.signal.aborted) return
				pause()
				fail("短评音频无法播放")
			}
			media.src = url
			await media.play()
		} catch (reason) {
			if (request.signal.aborted) return
			pause()
			fail(reason instanceof Error ? reason.message : "未能试听")
		}
	}

	const armSleepTimer = () => {
		clearSleepTimer()
		if (typeof sleepMode.value !== "number" || !active.value) return
		if (sleepLeft.value <= 0) sleepLeft.value = sleepMode.value * 60
		sleepTimer = setInterval(() => {
			if (!active.value) { clearSleepTimer(); return }
			sleepLeft.value = Math.max(0, sleepLeft.value - 1)
			if (audio && sleepLeft.value <= 3 && sleepLeft.value > 0) {
				audio.volume = baseVolume() * (sleepLeft.value / 4)
			}
			if (sleepLeft.value <= 0) {
				sleepMode.value = "off"
				pause()
				report("睡眠定时结束，已保存当前播放位置")
			}
		}, 1000)
	}

	const setRate = (next: PlaybackRate) => {
		rate.value = next
		if (audio) audio.playbackRate = next
		try { localStorage.setItem(RATE_KEY, String(next)) } catch { /* ignore */ }
	}

	const cycleRate = () => {
		const next = RATES[(RATES.indexOf(rate.value) + 1) % RATES.length]
		setRate(next)
	}

	const setSleepMode = (next: SleepMode) => {
		sleepMode.value = next
		sleepLeft.value = typeof next === "number" ? next * 60 : 0
		if (audio) audio.volume = baseVolume()
		if (typeof next === "number" && active.value) armSleepTimer()
		else clearSleepTimer()
	}

	const cycleSleep = () => {
		const next = SLEEP_MODES[(SLEEP_MODES.indexOf(sleepMode.value) + 1) % SLEEP_MODES.length]
		setSleepMode(next)
	}

	const start = async (position?: number) => {
		const episode = selected.value
		if (!episode || !isEpisodeReady(episode) || document.hidden || window.__noriAppPaused) return
		if (quiet()) { if (active.value) pause(); report("声音已暂停，请先恢复声音或解除静音"); return }
		beforePlay()
		const total = duration(episode)
		episode.position = Math.min(total, Math.max(0, position ?? (episode.position >= total ? 0 : episode.position)))
		episode.lastHeard = Date.now()
		let index = 0
		let offset = 0
		while (index < episode.chapters.length - 1 && episode.position >= offset + episode.chapters[index].seconds) {
			offset += episode.chapters[index++].seconds
		}
		release()
		const ticket = sequence
		state.value = "buffering"
		report("")
		try {
			const blob = await loadAudio(episode.id, index)
			if (ticket !== sequence) return
			if (quiet() || document.hidden || window.__noriAppPaused) { pause(); return }
			if (!blob) { pause(); report("本章音频缺失，请重录后再听"); return }
			url = URL.createObjectURL(blob)
			const media = new Audio()
			audio = media
			media.muted = !!window.NoriAudioFocus
			media.volume = baseVolume()
			media.playbackRate = rate.value
			media.onplaying = () => {
				if (ticket !== sequence) return
				if (quiet() || document.hidden || window.__noriAppPaused) { pause(); return }
				state.value = "playing"
				if (ticket !== sequence) return
				media.muted = false
				media.playbackRate = rate.value
				armSleepTimer()
			}
			media.onwaiting = () => { state.value = "buffering" }
			media.onpause = () => { if (!media.ended) pause() }
			media.ontimeupdate = () => {
				episode.position = Math.min(total, offset + media.currentTime)
				episode.lastHeard = Date.now()
				if (Date.now() - checkpoint > 3000) {
					checkpoint = Date.now()
					save(episode)
				}
			}
			media.onended = () => {
				if (sleepMode.value === "chapter") {
					sleepMode.value = "off"
					const nextPos = Math.min(total, offset + episode.chapters[index].seconds)
					release()
					state.value = "paused"
					episode.position = nextPos
					save(episode)
					report("本章已播完，睡眠定时已暂停")
					return
				}
				if (index + 1 < episode.chapters.length) void start(offset + episode.chapters[index].seconds)
				else {
					release()
					state.value = "paused"
					episode.position = total
					save(episode)
				}
			}
			media.onerror = () => { pause(); report("音频无法解码") }
			media.onloadedmetadata = () => {
				media.currentTime = Math.max(0, episode.position - offset)
				media.playbackRate = rate.value
			}
			media.src = url
			await media.play()
		} catch (error) {
			if (ticket === sequence) {
				pause()
				report(error instanceof Error ? error.message : "未能播放")
			}
		}
	}

	const seek = (position: number) => {
		const episode = selected.value
		if (!episode || !isEpisodeReady(episode)) return
		const target = Math.min(duration(episode), Math.max(0, position))
		if (active.value && target < duration(episode)) void start(target)
		else {
			pause()
			episode.position = target
			save(episode)
		}
	}

	const skip = (deltaSeconds: number) => {
		const episode = selected.value
		if (!episode) return
		seek((episode.position || 0) + deltaSeconds)
	}

	const jumpChapter = (delta: -1 | 1) => {
		const episode = selected.value
		if (!episode || !chapterStarts.value.length) return
		const current = chapterIndex.value
		if (delta === -1) {
			const startOfCurrent = chapterStarts.value[current] ?? 0
			if ((episode.position || 0) - startOfCurrent > 3 || current === 0) {
				seek(startOfCurrent)
				return
			}
			seek(chapterStarts.value[current - 1] ?? 0)
			return
		}
		if (current + 1 < chapterStarts.value.length) seek(chapterStarts.value[current + 1])
	}

	return {
		state,
		active,
		previewing,
		playClip,
		rate,
		sleepMode,
		sleepLeft,
		chapterStarts,
		chapterIndex,
		currentChapter,
		start,
		pause,
		seek,
		skip,
		jumpChapter,
		setRate,
		cycleRate,
		setSleepMode,
		cycleSleep,
	}
}

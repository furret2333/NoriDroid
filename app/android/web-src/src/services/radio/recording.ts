import type {Settings} from "../chat"
import {fishConfigOf, cosyConfigOf, providerOf} from "../tts"
import {streamFishTTS} from "../tts/fishaudio"
import {streamCosyTTS} from "../tts/cosyvoice"
import {withTtsTransport} from "../tts/transportQueue"

export const recordChapter = async (cfg: Settings, text: string, signal: AbortSignal, task?: string) => {
	const blob = await withTtsTransport(true, async () => {
		signal.throwIfAborted()
		const parts: ArrayBuffer[] = []
		const collect = (chunk: Uint8Array) => { parts.push(new Uint8Array(chunk).buffer) }
		const cosy = providerOf(cfg) === "cosyvoice"
		const stop = () => cosy ? window.NoriChat?.cosyTtsStop?.() : window.NoriChat?.ttsStop?.()
		signal.addEventListener("abort", stop, {once: true})
		try {
			const result = cosy ? await streamCosyTTS(text, cosyConfigOf(cfg), collect, signal, task)
				: await streamFishTTS(text, {...fishConfigOf(cfg), format: "mp3"}, collect, signal, task)
			signal.throwIfAborted()
			if (!result.ok || !parts.length) throw Error(result.error || "本章没有收到音频")
			return new Blob(parts, {type: "audio/mpeg"})
		} finally { signal.removeEventListener("abort", stop) }
	})
	const context = new AudioContext()
	try {
		const decoded = await context.decodeAudioData(await blob.arrayBuffer())
		if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) throw Error("本章音频不可播放")
		return {blob, seconds: decoded.duration}
	} finally { await context.close() }
}

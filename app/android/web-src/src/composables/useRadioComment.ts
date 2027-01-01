import {computed, reactive, ref, watch} from "vue"
import type {Settings} from "../services/chat"
import {isTtsReady, providerOf} from "../services/tts"
import {newRadioTask, requestText, voiceKey} from "../services/radio/program"
import {recordChapter} from "../services/radio/recording"
import {grounded} from "../services/radio/materials"
import {evergreenTopics, isDiscussion, validTopic, type Topic, type FeedReply} from "../services/radio/feed"
import type {useRadioPlayer} from "./useRadioPlayer"

type ClipPlayer = Pick<ReturnType<typeof useRadioPlayer>, "previewing" | "playClip" | "pause" | "state">
type Style = "轻松" | "认真" | "一句话"

// Short comments and clips live only in this radio session. Never cache follow-up questions.
const stylePreference = "radio.comment.style.v1"
export function useRadioComment(settings: () => Settings, interacting: () => boolean, quiet: () => boolean, player: ClipPlayer,
	silent: () => boolean = () => false) {
	const text = ref("")
	const error = ref("")
	const answer = ref("")
	const style = ref<Style>("轻松")
	const rememberStyle = ref(false)
	try {
		const saved = localStorage.getItem(stylePreference)
		if (saved === "轻松" || saved === "认真" || saved === "一句话") {
			style.value = saved
			rememberStyle.value = true
		}
	} catch { /* Keep the default for this session. */ }
	watch([style, rememberStyle], () => {
		try {
			if (rememberStyle.value) localStorage.setItem(stylePreference, style.value)
			else localStorage.removeItem(stylePreference)
		} catch { error.value = "本机未能保存口吻" }
	})
	const comments = new Map<string, {text: string; task: string}>()
	const clips = new Map<string, Blob>()
	function keep<T>(store: Map<string, T>, key: string, value: T) {
		if (store.size >= 6) store.delete(store.keys().next().value!)
		store.set(key, value)
	}
	const writing = ref(false)
	let request: AbortController | undefined
	let audio: {key: string; blob: Blob} | undefined
	let offset = 0
	let lastKey = ""
	let task: string | undefined
	let generation = 0
	const hidden = () => document.hidden || window.__noriAppPaused
	const canPlay = () => !hidden() && !quiet() && !interacting()
	const aiName = computed(() => settings().model.trim() || "未设置文字模型")
	const voiceName = computed(() => providerOf(settings()) === "cosyvoice" ? "千问" : "Fish Audio")
	const listening = computed(() => player.previewing.value && player.state.value === "playing")
	function stop() {
		generation++
		request?.abort()
		request = undefined
		writing.value = false
		if (player.previewing.value) player.pause()
	}
	function clear() {
		stop()
		error.value = ""
		text.value = ""
		answer.value = ""
		offset = 0
		audio = undefined
		lastKey = ""
		task = undefined
	}
	async function generate(instruction: string, context: unknown, taskId?: string) {
		if (request || hidden()) return
		if (silent()) { error.value = "请先在聊天中解除全局安静"; return }
		if (interacting()) { error.value = "等当前对话结束后再试"; return }
		const current = request = new AbortController()
		writing.value = true
		error.value = ""
		try {
			const result = await requestText(settings(), instruction, context, current.signal, taskId)
			if (!current.signal.aborted && !hidden()) return result
		} catch (reason) {
			if (!current.signal.aborted) error.value = reason instanceof Error ? reason.message : "短评生成失败"
		} finally {
			if (request === current) {
				request = undefined
				writing.value = false
			}
		}
	}
	async function ask(topic: Topic, replies: FeedReply[] = [], question = "") {
		if (request || hidden()) return
		const local = !topic.url && evergreenTopics.some(item => item.title === topic.title && item.summary === topic.summary && item.source === topic.source)
		if (!local && !validTopic(topic)) {
			error.value = "来源不可核对，请重新选材"
			return
		}
		if (replies.length > 3 || new Set(replies.map(r => r.id)).size !== replies.length ||
			replies.some(reply => !isDiscussion(topic) || reply.topicId !== topic.id)) {
			error.value = "请重新选择同一讨论里的回复"
			return
		}
		const evidence = [topic.title, ...(replies.length ? replies.map(r => r.text) : [topic.summary.slice(0, 420)])].filter(Boolean)
		const details = {来源: topic.source, 题目: topic.title, 选段: evidence.slice(1)}
		const key = JSON.stringify([details, topic.url, topic.published, topic.summary, replies.map(r => [r.id, r.published]),
			style.value, settings().model, settings().baseUrl])
		if (!question && lastKey === key && text.value) return
		if (question && lastKey !== key) {
			clear()
			error.value = "材料或模型已变化，请先重新生成短评"
			return
		}
		if (question) {
			stop()
			const ticket = generation
			answer.value = ""
			const result = await generate("仅据所选材料和上次短评回应问题。分清原话和观察，无证据就说明。简短回答，不编造链接、楼层或引语。",
				{...details, 刚才的短评: text.value, 问题: question.slice(0, 300)}, task)
			if (ticket === generation && result) answer.value = grounded(result.slice(0, 600), evidence)
			return
		}
		clear()
		const cached = comments.get(key)
		if (cached) {
			lastKey = key
			text.value = cached.text
			task = cached.task
			return
		}
		const ticket = generation
		task = newRadioTask()
		const instruction = "只说自己的观察。本次口吻为" + style.value + "。给出 60 到 85 汉字的口语短评。要求一句话时只说一句。" +
			(replies.length ? "只评这几条回复，遇到共同点也可以说。不要推断整帖倾向。" : "有导语只说导语，有标题只谈题目。") +
			"不要引用原话、代替作者发言或模仿作者。不要楼层、标题、链接和标签。"
		const result = await generate(instruction, details, task)
		if (!result || ticket !== generation) return
		if (result.length > 180) { error.value = "短评长度不合适，可以重新生成"; return }
		lastKey = key
		text.value = grounded(result, evidence)
		keep(comments, key, {text: text.value, task})
	}
	async function translate(original: string) {
		if (request || hidden()) return
		return generate("只把提供的英文片段译成中文。保留不确定性，不加解说或链接。", {原文: original.slice(0, 2000)})
	}
	async function listen(prefix = "", ended?: () => void, literal?: string) {
		const spoken = literal ?? text.value
		if (!spoken || player.previewing.value || hidden()) return
		const cfg = settings()
		if (quiet()) { error.value = "当前保持安静，解除静音后可试听"; return }
		if (interacting()) { error.value = "等当前对话结束后再试"; return }
		if (!isTtsReady(cfg) || (providerOf(cfg) === "cosyvoice" && !cfg.cosyVoice?.trim())) {
			error.value = "请先在语音设置里启用并配置朗读"
			return
		}
		error.value = ""
		const key = JSON.stringify([lastKey, style.value, voiceKey(cfg),
			providerOf(cfg) === "cosyvoice" ? cfg.cosyBaseUrl : cfg.ttsBaseUrl, prefix, spoken])
		const taskId = literal === undefined && task ? task : newRadioTask()
		if (audio?.key !== key) offset = 0
		await player.playClip(async signal => {
			const saved = literal === undefined ? clips.get(key) : undefined
			if (saved) { audio = {key, blob:saved}; return saved }
			if (audio?.key === key) return audio.blob
			const {blob} = await recordChapter(cfg, prefix + spoken, signal, taskId)
			signal.throwIfAborted()
			if (literal === undefined && blob.size <= 2_000_000) keep(clips, key, blob)
			audio = {key, blob}
			return blob
		}, canPlay, message => { error.value = message }, {
			offset, position: seconds => { offset = seconds },
			ended: () => { offset = 0; ended?.() },
		})
	}
	return reactive({text, error, answer, style, rememberStyle, writing, aiName, voiceName, listening, playing: player.previewing, ask, listen, stop, clear, translate})
}

import {computed, ref} from "vue"
import type {Settings} from "../services/chat"
import {isTtsReady, stop} from "../services/tts"
import {deleteEpisode, loadLibrary, saveEpisode} from "../services/radio/library"
import {duration, formats, planWeights, requestText, voiceKey, type Episode, type Format, type Minutes} from "../services/radio/program"
import {listTitles, chapterTitles, radioText} from "../services/radio/output"
import {recordChapter} from "../services/radio/recording"
import {useRadioPlayer} from "./useRadioPlayer"
import {useRadioIdeas} from "./useRadioIdeas"

export const useRadio = (settings: () => Settings, interacting: () => boolean) => {
	const library = ref<Episode[]>([])
	const selected = ref<Episode>()
	const title = ref("")
	const format = ref<Format>("深夜电台")
	const minutes = ref<Minutes>(8)
	const message = ref("")
	const job = ref("")
	const cards = ref<string[]>([])
	const interests = ref<string[]>([])
	let controller: AbortController | undefined
	const report = (text: string) => { message.value = text }
	const player = useRadioPlayer(selected, () => Number(settings().ttsVolume ?? 1), report, stop)
	const resume = computed(() => library.value.filter(item => item.lastHeard && item.position < duration(item)).sort((left, right) => right.lastHeard - left.lastHeard)[0])
	const load = async () => {
		try {
			const saved = JSON.parse(localStorage.getItem("radio.interests.v1") || "[]")
			if (Array.isArray(saved)) interests.value = saved.filter(value => typeof value === "string")
			library.value = (await loadLibrary()).reverse().map(item => ({...item, title: radioText(item.title), chapters: item.chapters.map(part => ({...part, title: radioText(part.title), text: radioText(part.text)}))}))
		} catch { report("无法读取本机电台档案") }
	}
	const toggleInterest = (input: string) => {
		const word = input.trim().slice(0, 120)
		if (!word) return
		const next = interests.value.includes(word) ? interests.value.filter(value => value !== word) : [...interests.value, word]
		try { localStorage.setItem("radio.interests.v1", JSON.stringify(next)); interests.value = next } catch { report("兴趣未能保存") }
	}
	const run = async (label: string, task: (signal: AbortSignal) => Promise<void>) => {
		if (controller) return
		controller = new AbortController(); job.value = label; report("")
		try { await task(controller.signal) } catch (error) { report(controller.signal.aborted ? "已取消，已完成的章节仍然保留" : error instanceof Error ? error.message : "制作失败，请重试") }
		finally { controller = undefined; job.value = "" }
	}
	const ideas = useRadioIdeas(settings,run,interacting)
	const discover = (mood: string, narrow = false) => run("正在调谐选题", async signal => {
		const answer = await requestText(settings(), narrow ? "把原题缩小成两个具体的常青选题。每行仅一个节目题目，共两行。" : "给出两张各有具体画面的常青节目卡，一张贴近兴趣，一张稍作延伸。每行仅一个题目，共两行。避开上轮题目。", {心情或原题: mood, 已确认兴趣: interests.value, 上一轮: cards.value}, signal)
		const options = listTitles(answer, 2)
		const seed = (narrow ? mood : interests.value[0]) || "日常生活"
		cards.value = [...new Set([...options, `${seed}里容易错过的细节`, `从一个声音聊起：${seed}`])].slice(0, 2)
	})
	const select = (episode: Episode) => { if (selected.value?.id !== episode.id) player.pause(); selected.value = episode }
	const airtimeRate = (key: string) => {
		const samples = library.value.filter(item => item.voiceKey === key).flatMap(item => item.chapters.filter(chapter => chapter.seconds > 0))
		return samples.length ? Math.max(100, Math.min(420, 60 * samples.reduce((sum, part) => sum + part.text.length, 0) / samples.reduce((sum, part) => sum + part.seconds, 0))) : 240
	}
	const produce = (existing?: Episode, source?: import("../services/radio/feed").Topic, inspiration?: string) => run("正在编排大纲", async signal => {
		if (!existing && !title.value.trim()) throw Error("请先选一个话题")
		const episode = existing ?? {inspiration, source: source ? {...source} : undefined, id: Date.now() + "-" + Math.random().toString(36).slice(2), title: title.value.trim(), format: format.value, minutes: minutes.value, chapters: [], lastHeard: 0, position: 0, voiceKey: voiceKey(settings())}
		const weights = planWeights(episode.minutes)
		const context = {题目: episode.title, 栏目: episode.format, 编排: formats[episode.format], 分钟: episode.minutes, 已确认的聊天摘要: episode.inspiration, 来源材料: episode.source}
		const yieldToChat = async () => {
			while (interacting()) { signal.throwIfAborted(); job.value = "等当前对话结束"; await new Promise(resolve => setTimeout(resolve, 250)) }
			signal.throwIfAborted()
		}
		if (!episode.chapters.length) {
			await yieldToChat()
			const outline = await requestText(settings(), "按时长划分开场、主体和收束，每章有独立的新场景、例子或情节。严格依各章比例，每行一个简短章节标题，无其他文字。", {...context, 各章比例: weights}, signal)
			episode.chapters = chapterTitles(outline, weights.length).map(name => ({title: name, text: "", seconds: 0}))
			await saveEpisode(episode); library.value.unshift(episode)
		}
		select(episode)
		const current = selected.value!
		for (const [index, chapter] of current.chapters.entries()) {
			if (chapter.text) continue
			await yieldToChat(); job.value = "正在写：" + chapter.title
			chapter.text = await requestText(settings(), "只写本章可直接朗读的普通话广播正文，不加标题、舞台指示或标签。紧接前文，不重复开场。按目标字数展开。", {...context, 大纲: current.chapters.map(part => part.title), 本章: chapter.title, 前章结尾: current.chapters[index - 1]?.text.slice(-260), 目标字数: Math.round(airtimeRate(current.voiceKey) * current.minutes * weights[index])}, signal)
			if (!chapter.text) throw Error("本章没有收到可朗读的正文，点「继续写稿」即可重试")
			await saveEpisode(current)
		}
		if (!isTtsReady(settings()) || (settings().ttsProvider === "cosyvoice" && !settings().cosyVoice.trim())) { report("节目稿已保存，配置语音后可补配音"); return }
		for (const [index, chapter] of current.chapters.entries()) {
			if (chapter.seconds) continue
			await yieldToChat(); job.value = "正在配音：" + chapter.title + "（已完成 " + current.chapters.filter(part => part.seconds).length + "/" + weights.length + "）"
			const {blob, seconds} = await recordChapter(settings(), chapter.text, signal)
			signal.throwIfAborted(); chapter.seconds = seconds
			try { await saveEpisode(current, {index, blob}) } catch (error) { chapter.seconds = 0; throw error }
		}
		report("这期节目已保存，可以离线收听")
	})
	const remove = async (episode: Episode) => {
		if (job.value || !window.confirm("删除《" + episode.title + "》的稿件和音频？")) return
		if (selected.value?.id === episode.id) player.pause()
		try { await deleteEpisode(episode.id); library.value = library.value.filter(item => item.id !== episode.id); if (selected.value?.id === episode.id) selected.value = undefined } catch { report("未能删除节目") }
	}
	const cancel = () => controller?.abort()
	return {ideas, library, selected, title, format, minutes, message, job, cards, interests, resume, ...player, load, toggleInterest, discover, select, produce, remove, cancel}
}

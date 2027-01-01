import {computed, ref} from "vue"
import type {Settings} from "../services/chat"
import {isTtsReady, stop} from "../services/tts"
import {deleteEpisode, loadAudio, loadLibrary, saveEpisode} from "../services/radio/library"
import {canProduce, grounded, restoreTape, segment, tapePrompt, verifyDiscussion, type Tape} from "../services/radio/materials"
import {isDiscussion, validTopic} from "../services/radio/feed"
import {useRadioTape} from "./useRadioTape"
import {duration, formats, planWeights, requestText, voiceKey, type Episode, type Format, type Minutes} from "../services/radio/program"
import {listTitles, chapterTitles, radioText} from "../services/radio/output"
import {recordChapter} from "../services/radio/recording"
import {useRadioPlayer} from "./useRadioPlayer"
import {useRadioIdeas} from "./useRadioIdeas"
import {useRadioFeed} from "./useRadioFeed"
import {useRadioComment} from "./useRadioComment"

export type RadioView = "landing" | "home" | "feed" | "direct" | "confirm" | "studio" | "listen" | "archive"
export const useRadio = (settings: () => Settings, interacting: () => boolean, quiet: () => boolean = () => false,
	silent: () => boolean = () => false) => {
	const library = ref<Episode[]>([])
	const selected = ref<Episode>()
	const title = ref("")
	const format = ref<Format>("深夜电台")
	const minutes = ref<Minutes>(8)
	const message = ref("")
	const job = ref("")
	const cards = ref<string[]>([])
	const interests = ref<string[]>([])
	let feed: ReturnType<typeof useRadioFeed> | undefined
	const browseFeed = () => feed ??= useRadioFeed(() => interests.value)
	const seedVersion = ref(0)
	const resumeView = ref<{tab: RadioView; scroll?: number; thread?: import("../services/radio/feed").Topic; source?: import("../services/radio/feed").Topic; fromTape: boolean}>()
	let controller: AbortController | undefined
	const report = (text: string) => { message.value = text }
	const player = useRadioPlayer(selected, () => Number(settings().ttsVolume ?? 1), report, stop, quiet)
	const comment = useRadioComment(settings, interacting, quiet, player, silent)
	const tape = useRadioTape()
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
		if (silent()) { report("请先在聊天中解除全局安静"); return }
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
	const produce = (existing?: Episode, source?: import("../services/radio/feed").Topic, inspiration?: string,
		textOnly = existing?.chapters.some(part => !part.text) ?? false, pilot = false, collection?: Tape) => run("正在编排大纲", async signal => {
		if (!existing && !title.value.trim()) throw Error("请先选一个话题")
		const episode: Episode = existing ?? {inspiration, source: source ? {...source} : undefined,
			tape: collection ? restoreTape(collection) : undefined, id: Date.now() + "-" + Math.random().toString(36).slice(2),
			title: title.value.trim(), format: format.value, minutes: minutes.value, chapters: [], lastHeard: 0, position: 0, voiceKey: voiceKey(settings())}
		const writing = !episode.chapters.length || episode.chapters.some(part => !part.text)
		if (episode.source && writing && !validTopic(episode.source)) throw Error("原文已无法核对，请重新选材")
		const snapshot = episode.tape && writing ? restoreTape(episode.tape) : undefined
		if (snapshot && !canProduce(snapshot)) throw Error("选材不完整，请回到合辑补充")
		const discussions = snapshot?.segments.filter(item => isDiscussion(item.topic)) ??
			(writing && episode.source && isDiscussion(episode.source) ? [segment(episode.source)] : [])
		const weights = planWeights(episode.minutes)
		const material = episode.source && {来源: episode.source.source, 发布日期: episode.source.published, 摘要: episode.source.summary}
		const batch = snapshot ? tapePrompt(snapshot) : undefined
		const evidence = batch?.选材.flatMap(row => [row.标题, row.选段, ...row.回复摘录]) ?? (material ? [episode.title, material.摘要] : [])
		const context = {题目: episode.title, 栏目: episode.format, 编排: formats[episode.format], 分钟: episode.minutes,
			已确认的聊天摘要: episode.inspiration, 来源材料: batch ?? material}
		const yieldToChat = async () => {
			while (interacting()) { signal.throwIfAborted(); job.value = "等当前对话结束"; await new Promise(resolve => setTimeout(resolve, 250)) }
			signal.throwIfAborted()
		}
		if (discussions.length) {
			await yieldToChat()
			job.value = "正在核对选段"
			for (const item of discussions) await verifyDiscussion(item, signal)
		}
		if (!episode.chapters.length) {
			await yieldToChat()
			job.value = "正在编排大纲"
			const outline = await requestText(settings(), "按选材顺序和时长划分开场、主体和收束。选材仅为导语或局部摘录，不假定已读全文。严格依各章比例，每行一个简短章节标题，不编造引语或楼层，无其他文字。", {...context, 各章比例: weights}, signal, episode.id)
			episode.chapters = chapterTitles(outline, weights.length).map(name => ({title: name, text: "", seconds: 0}))
			await saveEpisode(episode); library.value.unshift(episode)
		}
		select(episode)
		const current = selected.value!
		for (const [index, chapter] of current.chapters.entries()) {
			if (pilot && index > 0) break
			if (chapter.text) continue
			await yieldToChat(); job.value = "正在写：" + chapter.title
			const instruction = "只写本章可直接朗读的普通话广播正文，不加标题、舞台指示或标签。区分发布者、读者和主播观点。仅有导语就说明依据导语。不要编造任何楼层、链接或引语。紧接前文，不重复开场。按目标字数展开。" +
				(episode.format === "小小剧场" ? "明确标注虚构，角色与真人分开。" : "")
			const draft = await requestText(settings(), instruction, {...context, 大纲: current.chapters.map(part => part.title), 本章: chapter.title, 前章结尾: current.chapters[index - 1]?.text.slice(-260), 目标字数: Math.round(airtimeRate(current.voiceKey) * current.minutes * weights[index])}, signal, current.id)
			chapter.text = episode.format === "小小剧场" ? draft : grounded(draft, evidence)
			if (!chapter.text) throw Error("本章没有收到可朗读的正文，点「继续写稿」即可重试")
			try { await saveEpisode(current) } catch (error) { chapter.text = ""; throw error }
		}
		if (textOnly) { report("节目稿已保存，可随时补配音"); return }
		if (!isTtsReady(settings()) || (settings().ttsProvider === "cosyvoice" && !settings().cosyVoice.trim())) { report("节目稿已保存，配置语音后可补配音"); return }
		for (const [index, chapter] of current.chapters.entries()) {
			if (pilot && index > 0) break
			if (chapter.seconds) continue
			await yieldToChat(); job.value = "正在配音：" + chapter.title + "（已完成 " + current.chapters.filter(part => part.seconds).length + "/" + weights.length + "）"
			const {blob, seconds} = await recordChapter(settings(), chapter.text, signal, current.id)
			signal.throwIfAborted(); chapter.seconds = seconds
			try { await saveEpisode(current, {index, blob}) } catch (error) { chapter.seconds = 0; throw error }
		}
		report(pilot ? "首章已保存，点试听首章即可收听" : "这期节目已保存，可以离线收听")
	})
	const preview = async (episode: Episode) => {
		if (quiet() || interacting()) { report("当前静音或对话正在进行，暂不试听"); return }
		if (episode !== selected.value || !episode.chapters[0]?.seconds) return
		await player.playClip(async () => {
			const blob = await loadAudio(episode.id, 0)
			if (!blob) throw Error("首章音频不可用")
			return blob
		}, () => !document.hidden && !window.__noriAppPaused && !quiet() && !interacting() && selected.value === episode, report)
	}
	const remove = async (episode: Episode) => {
		if (job.value || !window.confirm("删除《" + episode.title + "》的稿件和音频？")) return
		if (selected.value?.id === episode.id) player.pause()
		try { await deleteEpisode(episode.id); library.value = library.value.filter(item => item.id !== episode.id); if (selected.value?.id === episode.id) selected.value = undefined } catch { report("未能删除节目") }
	}
	const seedEpisode = (topicTitle: string, summary: string, preferredFormat?: Format) => {
		if (job.value) { report("当前正在制作节目，完成后可再带入新灵感"); return }
		if (preferredFormat) format.value = preferredFormat
		resumeView.value = {tab: "home", fromTape: false}
		ideas.seed(topicTitle, summary)
		seedVersion.value++
		report("已带入灵感，可微调标题、频道与时长后制作")
	}
	const cancel = () => controller?.abort()
	return {ideas, library, selected, title, format, minutes, message, job, cards, interests, resume, resumeView, seedVersion, ...player, load, toggleInterest, discover, select, produce, remove, seedEpisode, cancel, browseFeed, comment, preview, tape, quiet}
}

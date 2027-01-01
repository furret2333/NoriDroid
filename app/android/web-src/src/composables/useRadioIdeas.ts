import {ref} from "vue"
import {requestText} from "../services/radio/program"
import type {Settings} from "../services/chat"

type Turn = {speaker: "我" | "Nori"; text: string}
type Run = (label:string, task:(signal:AbortSignal)=>Promise<void>)=>Promise<void>
export function useRadioIdeas(settings:()=>Settings, run:Run, interacting:()=>boolean) {
	const turns = ref<Turn[]>([]), draft = ref(""), proposal = ref<{title:string; summary:string}>()
	const ask = async (instruction:string, signal:AbortSignal) => {
		while (interacting()) { signal.throwIfAborted(); await new Promise(resolve => setTimeout(resolve,250)) }
		return requestText(settings(),instruction,{本次电台闲聊:turns.value.slice(-24)},signal)
	}
	const reply = () => run("Nori 正在听", async signal => {
		const text = draft.value.trim().slice(0,800)
		if (!text && turns.value[turns.value.length-1]?.speaker !== "我") return
		if (text) { turns.value.push({speaker:"我",text}); draft.value = ""; proposal.value = undefined }
		const answer = await ask("像和熟悉的听众聊天一样接住刚才的一件具体小事。短短一两句，可以自然地问一个问题，不给选题列表，不写节目，不假装知道对方没说的经历。", signal)
		if (!answer) throw Error("没有收到回复，可以再试一次")
		turns.value.push({speaker:"Nori",text:answer})
	})
	const summarize = () => run("正在整理灵感",async signal => {
		if (!turns.value.length) return
		const text = await ask("从这次对话里提炼一个适合电台的具体话题，不虚构听众的个人经历。第一行只给节目标题，随后用一两句话总结想聊的细节和角度。不加前言、标签或编号。",signal)
		const [first,...rest] = text.split(/\n+/).map(part=>part.trim()).filter(Boolean)
		if (!first) throw Error("未能整理话题，请重试")
		proposal.value = {title:first.replace(/^(标题|主题)[：:]\s*/,"").slice(0,120),summary:(rest.join(" ") || text).replace(/^摘要[：:]\s*/,"").slice(0,600)}
	})
	const seed = (title: string, summary: string) => {
		const cleanTitle = title.trim().slice(0, 120)
		const cleanSummary = summary.trim().slice(0, 600)
		if (!cleanTitle || !cleanSummary) return
		turns.value = []
		draft.value = ""
		proposal.value = {title: cleanTitle, summary: cleanSummary}
	}
	const reset = () => { turns.value=[]; draft.value=""; proposal.value=undefined }
	return {turns,draft,proposal,reply,summarize,seed,reset}
}

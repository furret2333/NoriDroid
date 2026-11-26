import {splitSpeechText} from "../tts"
import {stripInternalPromptMetadata} from "./replyMetadata"

const MAX_BUBBLE_LEN = 60

/**
 * 气泡显示文本: 统一省略号显示, 防止被 CSS 断行拆开.
 * - 连续英文点 (AI 可能输出 "......") → 单个中文省略号 "…"
 * - 中文省略号 (…… 或 ······) → 合并为单个 "…"
 * 单个字符永远不会被断行拆开.
 */

export const bubbleText = (content: string): string =>
	stripInternalPromptMetadata(content)
		.replace(/\.{2,20}/g, "…")
		.replace(/…{2,}/g, "…")
		.replace(/·{2,}/g, "…")

/**
 * 按句拆气泡 (仅显示用): 存储里一条消息, 显示时按句末标点切成多个独立气泡.
 * 复用 splitSpeechText 的切分规则 (。！？!?\n…), 超长无标点段用 MAX_BUBBLE_LEN 兜底.
 * 结果按内容缓存 (性能): 流式时每个增量都触发重渲染, 模板里直接调用会让
 * 全部历史消息每帧重切一遍 —— 长对话打字/流式输出卡顿的根源. 内容字符串
 * 不可变 → 缓存按内容做键, 只有正在生长的那条会重算.
 */
const segCache = new Map<string, string[]>()
export const bubbleSegments = (content: string): string[] => {
	const cleaned = stripInternalPromptMetadata(content)
	const hit = segCache.get(cleaned)
	if (hit) return hit
	const segs = computeBubbleSegments(cleaned)
	if (segCache.size > 150) segCache.clear() // 防止极长对话下缓存膨胀 (内容键不可枚举复用)
	segCache.set(cleaned, segs)
	return segs
}

const computeBubbleSegments = (content: string): string[] => {
	const raw = content ?? ""
	const segs: string[] = []
	let rest = raw
	const pushSeg = (t: string): void => {
		if (!t.trim()) return
		if (t.length > MAX_BUBBLE_LEN) {
			for (let i = 0; i < t.length; i += MAX_BUBBLE_LEN) {
				segs.push(t.slice(i, i + MAX_BUBBLE_LEN))
			}
		} else {
			segs.push(t)
		}
	}
	// 防死循环: 迭代上限 (正常回复最多几十句)
	for (let guard = 0; guard < 200; guard++) {
		// 气泡显示: 省略号不当句子边界 (否则 "……" 会被单独切出/挤到下一行)
		const {sentences, rest: r} = splitSpeechText(rest, 40, false)
		for (const s of sentences) pushSeg(s.trim())
		if (!r.trim()) break
		rest = r
		// splitSpeechText 对 <40 字的无标点 rest 不产生 sentences, 直接作为最后一段
		if (rest.length < 40) {
			pushSeg(rest.trim())
			break
		}
		// rest >= 40 字无标点: 下一轮 splitSpeechText 会按弱分隔或整段切出 sentences
	}
	return segs.filter(Boolean)
}

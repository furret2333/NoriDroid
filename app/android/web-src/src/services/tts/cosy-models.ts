/**
 * 千问 CosyVoice / Qwen-Audio-TTS 的模型清单, 以及"音色 ↔ 模型"关系的纯逻辑。
 *
 * 这些函数**刻意不依赖任何东西** (不 import 设置模块、不 import 合成实现、不碰 window),
 * 原因有两个:
 *   1. settings 层 (services/chat) 也要用它们做数据归一化,
 *      若从 cosyvoice.ts import 会把合成实现 (fishaudio / 播放器) 拖进无关 bundle;
 *   2. 纯函数才能被 Node 门禁直接测 —— tmp-memcheck/run-tts-tests.mjs 覆盖本文件全部导出。
 * 对应地: 改动本文件后**必须**跑 `node tmp-memcheck/run-tts-tests.mjs`。
 */

// https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list
export const QWEN4 = "qwen-audio-4-tts"
export const QWEN4_VOICES: Readonly<Record<string, string>> = {
	longanlingxin_v4: "龙安灵心",
	longanlingxi_v4: "龙安灵希",
	longanfengyue_v4: "龙安风悦",
	tangxiaoning_v4: "唐小柠",
	longanhuan_v4: "龙安欢",
	xunanchuan_v4: "许南川",
	fangqingyue_v4: "方清越",
	hanjinzhou_v4: "韩劲舟",
	heyaochen_v4: "贺曜辰",
	zhouzhiheng_v4: "周知衡",
	chenganhe_v4: "程安和",
	linyujia_v4: "林语嘉",
	qiaoqingyou_v4: "乔晴悠",
	suyuan_v4: "苏予安",
	fangtinglan_v4: "方庭岚",
	chenzhaoyang_v4: "陈昭阳",
	liangmoheng_v4: "梁墨衡",
	suhuaining_v4: "苏怀宁",
	chengshuyan_v4: "程书晏",
	Ethan_v4: "Ethan",
	Claire_v4: "Claire",
	Beth_v4: "Beth",
	Cally_v4: "Cally",
	Abby_v4: "Abby",
	xuyanchu_v4: "许言初",
	wenhuaizhi_v4: "闻怀之",
	huozhuoshi_v4: "霍拙石",
	longxiaoxia_v4: "龙小夏",
	yuxiaoyun_v4: "于小云",
	anmingyuan_v4: "安明远",
	longling_v4: "龙铃",
	longniuniu_v4: "龙牛牛",
	longxiu_v4: "龙修",
}

// 只列 SpeechSynthesizer 支持的型号。语音对话 Live 使用不同的会话协议。
export const COSY_MODELS = [QWEN4, "qwen-audio-3.1-tts-plus", "cosyvoice-v3.5-plus", "cosyvoice-v3.5-flash", "cosyvoice-v3-plus", "cosyvoice-v3-flash", "cosyvoice-v2", "qwen-audio-3.1-tts-flash", "qwen-audio-3.0-tts-plus", "qwen-audio-3.0-tts-flash"]

/** 一个用户克隆出来的音色, 以及它是为哪个模型克隆的。
 *  model 为空字符串 = 未知 (旧版本数据没存且前缀也认不出), 此时不做"跨模型"判断, 宁可少提示也不误报。 */
export interface CosyCloneVoice {
	id: string
	model: string
}

/**
 * 从音色 id 反推它属于哪个模型。
 *
 * 依据 (官方"声音复刻 HTTP API 参考"原文): 生成的音色名格式为
 *   `{target_model}-{prefix}-{唯一标识}`
 * 例如 `qwen-audio-3.0-tts-flash-myvoice-ab12cd`。
 * 所以用 "模型名 + -" 做前缀匹配即可 —— COSY_MODELS 里不存在互为带横线前缀的两个模型,
 * 无歧义, 遍历顺序也不影响结果 (该不变量由门禁的属性测试守着)。
 *
 * 用途: 旧版本克隆的音色没有记录所属模型。靠这条规则把它们认出来,
 * 否则它们会永远停在"归属未知 → 不做跨模型判断", 白丢一层保护。
 * 认不出来 (不属于清单中的模型, 例如手工填的其它 id) 返回 "", 调用方据此保持"未知"。
 */
export const cosyModelFromVoiceId = (id: string): string => {
	const v = (id ?? "").trim()
	if (!v) return ""
	if (Object.prototype.hasOwnProperty.call(QWEN4_VOICES, v)) return QWEN4
	for (const m of COSY_MODELS) {
		if (v.startsWith(m + "-")) return m
	}
	return ""
}

/**
 * 当前选中的音色属于哪个模型 (空音色返回 "")。
 * 优先级: settings 里记录的绑定 > 用音色 id 前缀反推。
 * 两者都认不出 → "" = 未知, 调用方不做跨模型判断。
 */
export const pickVoiceModel = (voice: string, cloneVoices: readonly CosyCloneVoice[] | undefined): string => {
	const id = (voice ?? "").trim()
	if (!id) return ""
	const known = (cloneVoices ?? []).find((v) => v?.id === id)?.model ?? ""
	return known || cosyModelFromVoiceId(id)
}

/**
 * 归一化 cosyCloneVoices: 兼容旧版的 string[] (只有 id) 以及各种坏数据。
 * 老用户升级后 settings.json 里是 ["myvoice_xxx"], 不归一化会在读设置时就崩。
 * 记录里没有 model 时用 cosyModelFromVoiceId 反推, 让旧数据也拿到"跨模型"保护。
 * 同 id 去重时**优先保留带 model 的那条** (信息更多)。
 */
export const normalizeCloneVoices = (v: unknown): CosyCloneVoice[] => {
	if (!Array.isArray(v)) return []
	const byId = new Map<string, CosyCloneVoice>()
	for (const it of v) {
		let id = ""
		let model = ""
		if (typeof it === "string") {
			id = it.trim()
		} else if (it && typeof it === "object") {
			const o = it as {id?: unknown; model?: unknown}
			id = typeof o.id === "string" ? o.id.trim() : ""
			model = typeof o.model === "string" ? o.model.trim() : ""
		}
		if (!id) continue
		if (!model) model = cosyModelFromVoiceId(id)
		// Map 对已存在的键不会改变插入顺序, 所以"先出现的排前面"这一点保持不变。
		const prev = byId.get(id)
		if (!prev || (!prev.model && model)) byId.set(id, {id, model})
	}
	return [...byId.values()]
}

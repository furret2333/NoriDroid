import {labelRequest, type Task} from "../usage"
import {DEFAULT_CHAT_BASE_URL} from "../serviceEndpoint"




// 音色↔模型的纯逻辑放在零依赖的 cosy-models 里 (好让 Node 门禁直接测, 不拖进合成实现)。
// 这里只做再导出, 保持既有调用方 (App.vue 等) 的 import 路径不变。
import {normalizeCloneVoices, type CosyCloneVoice} from "../tts/cosy-models"
import {normalizeRenderScale} from "../live2d/renderScale"
import {formatLocalTime, formatMessageTime, isValidTimestamp} from "../time"
import type {PomoConfig} from "../pomodoro"
// 界面字体 (system / wenkai / kuaile): 纯逻辑放零依赖模块, 这里只借它的归一化
import {normalizeUiFont, type UiFontChoice} from "../ui-font"
export {normalizeCloneVoices, type CosyCloneVoice}


/* 2026-10-01 用户要求：**内置人设已从 App 移除**（原文见 git 历史 / 桌面《Nori-人设设定.md》）。
   Nori 的人格完全来自用户导入的 `persona.md`；没有导入时就没有人格提示词（不会用任何内置文本兜底）。 */

export type BackgroundMode = "off" | "datasea" | "deep-sea"
export type DeepseaQuality = "balanced" | "fine"

/** 旧设置或非法值回落到原有深海画质。 */
export const normalizeDeepseaQuality = (value: unknown): DeepseaQuality => value === "fine" ? "fine" : "balanced"

/** 新字段有效时优先；旧设置只记录开关，缺失则沿用默认的数据海。 */
export const normalizeBackgroundMode = (mode: unknown, legacyDataseaBg: unknown): BackgroundMode => {
	if (mode === "off" || mode === "datasea" || mode === "deep-sea") return mode
	return legacyDataseaBg === false ? "off" : "datasea"
}

export interface Settings {
    pomo?: PomoConfig
	apiKey: string
	baseUrl: string
	model: string
	/** 上次选的 **Live2D 模型 id**（不是上面的 LLM `model`）。空 = 没选过，启动用已装列表第一个。
	 *  2026-09-30 修：此前没有这个字段，换模型后重启会回到列表第一个。 */
	live2dModel?: string
	
	bubbleScale: number
	/** 气泡最大宽度 (%, 默认 82; 越大气泡越宽, 越小句子越容易换行) */
	bubbleWidth: number
	renderScale: number
	/** Live2D 渲染帧率档位 (0 = 不限制)。档位定义见 services/live2d/frameCap.ts。
	 *  可选: 旧设置文件没有它, 读取时由 normalizeFps 回落默认档 */
	l2dFps?: number
	
	ttsEnabled: boolean
	/** 主窗口摸头反馈 (表情与轻摆) */
	petTouchEnabled: boolean
	/** 摸头柔光粒子与奖励效果 */
	petTouchEffects: boolean
	/** 摸头摩擦音效 */
	petTouchSound: boolean
	/** 摸头短台词朗读 (仍需配置 TTS) */
	petTouchSpeech: boolean
	/** Live2D 口型：默认关闭，开启后按实际播放音频振幅驱动 */
	lipSyncEnabled: boolean
	/** 语音提供商: fish / cosyvoice */
	ttsProvider: "fish" | "cosyvoice"
	ttsApiKey: string
	ttsBaseUrl: string
	ttsReferenceId: string
	ttsModel: string
	ttsFormat: string
	ttsChunkLength: number
	ttsLatency: string
	/** 朗读音量 (应用内 0~1; 只作用于本 App 的播放, 不改系统音量) */
	ttsVolume: number
	/** 背景音乐开关 (NoriOS 官方 OST 三首, 独立于朗读) */
	bgmEnabled: boolean
	/** 背景音乐曲目: "random" 随机 / 指定曲目 id (bgm_memory | bgm1 | nori_daily_manifold) */
	bgmTrack: string
	/** 背景音乐音量 (0~1, 默认压低不盖过朗读语音) */
	bgmVolume: number
	/** 按键音效音量 (0~1, 0 = 关闭) */
	sfxVolume: number
	/** 兼容旧版本的动态背景开关；写入时与 backgroundMode 同步。 */
	dataseaBg: boolean
	/** 背景选择；读取旧配置时由 dataseaBg 迁移。 */
	backgroundMode: BackgroundMode
	/** 深海场景独立画质，切换其他背景时保留。 */
	deepseaQuality: DeepseaQuality
	/**
	 * 界面字体 (2026-10-15 用户要求): system = 系统字体栈 / wenkai = 霞鹜文楷 / kuaile = 站酷快乐体。
	 * 后两者是随包的 OFL 1.1 子集（`scripts/subset-ui-fonts.py` 生成），
	 * 缺字（GB2312 之外的生僻字）自动回落系统字体。见 services/ui-font.ts。
	 */
	uiFont?: UiFontChoice
	/** 让 Nori 知道当前设备时间（默认开）；关闭后不注入当前时间和历史发送时间。 */
	timeAware: boolean
	/** Nori 主动搭话 (安静间隔 + 冷却 + 会话预算, 本地语料零 token) */
	ambientEnabled: boolean
	/** 安静模式: off 关闭 / auto 自动(每日 23:00–次日 8:00) / manual 手动开关 */
	quietMode: string
	/** 手动安静模式的立即静音开关 (仅 quietMode=manual 时生效) */
	quietOn: boolean
	/** 千问 CosyVoice 配置 (与 Fish 独立) */
	cosyApiKey: string
	cosyBaseUrl: string
	cosyModel: string
	cosyVoice: string
	cosyRate: number
	/** 用户克隆的音色列表 (声音克隆成功后自动加入)。
	 *  必须带 model —— 音色是分模型的, 官方明确"不能将一个模型的音色与另一个模型混用",
	 *  切换模型后继续用旧克隆会直接 InvalidParameter, 所以绑定关系必须持久化。 */
	cosyCloneVoices: CosyCloneVoice[]
	/** 摘要成功后自动裁剪旧聊天记录 (默认关) */
	trimHistory: boolean
	/** 用 LLM 辅助提取记忆 (更准, 每次回复多花少量 token; 默认关) */
	memoryLlmExtract: boolean
	/**
	 * **实时（逐句）记忆提取**开关 (2026-09-27 重构 P3), **默认 false**。
	 *
	 * 记忆的生产已改到"每次历史总结顺手筛出" (见 services/memory 的 summarizeIfNeeded):
	 * 一次总结调用同时出摘要 + 记忆块, 逐句通道(每轮 1~2 次小调用 + 判重决策 + 改口判据)
	 * 整体下线。留这个开关只为出问题能一键切回旧行为, 不是给日常用的。
	 */
	memoryRealtimeExtract: boolean
	/**
	 * **自动优化记忆示例** (2026-09-28, 用户的"整理优化"), **默认 false**。
	 * 开启后: 每新增 20 条生效记忆, 自动把库里已有记忆提炼成 few-shot 示例写进整理提示词
	 * (正例 = 你保留的; 反例 = 你删掉的)。零额外调用, 只是提示词长一点。
	 * 默认关的原因: 早期库里若有没清掉的垃圾, 例子会把那种风味固化 —— 首次使用会提示先自己过一遍。
	 */
	memoryAutoTuneExamples: boolean
	/**
	 * **记忆诊断日志** (2026-09-30, P1「观测闭环」), **默认 false**。
	 *
	 * 打开后: 每次整理在内存里留一条完整证据 —— 喂给模型的提示词、模型原始输出、解析出的条目、
	 * **被写入门槛挡下的**条目、写入结果、以及库状态（生效/收起/作废/总数）。
	 * 记忆库里随之出现「导出记忆诊断」按钮，导出的 JSONL 落在 `Download/NoriDroid/`。
	 *
	 * 为什么默认关 + 只留内存: 它含**主人的原话与记忆内容**（诊断必须如此），且日常聊天
	 * 完全不需要它 —— 关着时零开销、零落盘。重启 App 会清空（导出请在同一次里做）。
	 * 之前所有"提示词是否被遵守"的结论都只能标"推测"，就是因为设备上看不到这些。
	 */
	memoryDiagnostics: boolean
	memoryProfileInChat: boolean
	/** 用 LLM 语义召回记忆 (更准, 每次对话多一次小调用; 默认开) */
	smartRecall: boolean
	/** 用 LLM 选择回复表情 (更生动, 每次回复多花少量 token; 默认开) */
	emotionLlm: boolean
	/** DeepSeek 思考模式 (仅对 DeepSeek 端点生效; **默认开** —— 2026-10-02 用户纠正)。
	 *  开关是唯一口径: 开 → 传 enabled, 关 → 传 disabled (服务端默认就是开的, 不传等于没关);
	 *  见 resolveThinking */
	deepseekThinking: boolean
	/** 「思考模式默认开」这次口径变更的一次性迁移标记 (2026-10-02)。
	 *  老设置文件里那个 `deepseekThinking:false` 是**旧默认**自动写进去的, 不代表用户选择 ——
	 *  没有这个标记时按"默认开"处理一次; 标记落盘后, 用户手动关掉就永久生效, 不会再被翻回来。 */
	thinkDefaultV2?: boolean
	/** 头部跟随: 左右反向 (方向不对时现场调) */
	lookFlipX: boolean
	/** 头部跟随: 上下反向 */
	lookFlipY: boolean
	/** 头部跟随灵敏度 (0.1~0.5) */
	lookSens: number
	/** 退出后显示悬浮窗 Nori */
	floatEnabled: boolean
	/** 悬浮窗: 聊天气泡回复最大宽度 (%, 默认 82) */
	floatBubbleW: number
	/** 悬浮窗: Live2D 渲染分辨率 (x, 0.5~3.0, 同主 App 渲染分辨率) */
	floatRenderScale: number
	/**
	 * 显示在线人数（2026-10-21）: 主界面前台时每 5 分钟发一次**匿名心跳**
	 * （随机安装 ID + 版本号 → `NoriChat.presencePing`），服务端 10 分钟窗口去重计数。
	 * 默认开；关掉后一个请求都不发，关于页也不显示人数。见 services/presence.ts。
	 */
	presenceEnabled: boolean
}

/**
 * 「当前时间」提示块（2026-10-01 加）。
 *
 * 为什么要有：LLM 权重是固定的快照，**没有"现在"这个概念** —— 不给它时间，它会答不上"现在几点"，
 * 也会算错"下周三"。但**注入的位置很关键**：
 *   - 塞进 `nori-prompt.md` 开头、或做成第一条 system 消息 ⇒ 一个每次都变的前缀会让**提示词缓存**
 *     整段失效（Anthropic 官方文档点名的缓存反例；DeepSeek 的前缀缓存同理）；
 *   - 所以这里只产出一个**独立小块**，由调用方追加在人格与其它 system 块**之后**（越靠后越好）。
 * 参考实现：AgentScope 的 HintBlock（"instead of mutating the system prompt, so prompt caching still
 * works"）与 osaurus PR#2173（"never into the system prompt … must stay byte-stable"）。
 *
 * 纯度：给定 `now` 输出稳定，便于门禁断言；**调用方必须每次重新调用**（别缓存成常量，否则时间会变旧）。
 */
export const localTimeBlock = (now: Date = new Date(), gapMs = 0): string => {
	const week = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][now.getDay()]
	const hour = now.getHours()
	const period = hour < 5 ? "凌晨" : hour < 8 ? "清晨" : hour < 12 ? "上午" : hour < 14 ? "中午" : hour < 18 ? "下午" : "晚上"
	const gapHint = gapMs >= 5 * 60 * 1000
		? `距离上一条历史消息约 ${formatElapsed(gapMs)}，请以当前时间为准，不要把历史消息中的“现在、今天、昨晚”当作当前事实。\n`
		: ""
	return `【当前时间】${formatLocalTime(now)} ${week}\n当前时段：${period}。\n${gapHint}`
		+ "这是本轮请求发出时的设备本地时间，是判断「现在、今天、明天、下周三」的依据。"
		+ "即使用户没问时间，问候、作息建议和涉及「现在」的表达也要与本轮时间一致；自然聊天，不必每句话报时。"
		+ "历史消息的发送时间和摘要的原对话时间只代表当时，其中的「今天、昨晚、晚安」不能当作现在；发送时间也不等于文中事件发生时间。"
		+ "不要顺着旧的夜间对话认定现在还是晚上，也不要仅因用户说「困了、累了」就认定已到深夜。"
		+ "方括号中的时间标签是内部提示，绝对不要在回复中复述、引用或输出。"
}

const formatElapsed = (ms: number): string => {
	const totalMinutes = Math.max(1, Math.round(ms / 60000))
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	if (hours <= 0) return `${minutes} 分钟`
	if (minutes <= 0) return `${hours} 小时`
	return `${hours} 小时 ${minutes} 分钟`
}

export const DEFAULT_SETTINGS: Settings = {
	apiKey: "",
	baseUrl: DEFAULT_CHAT_BASE_URL,
	model: "",
	live2dModel: "",
	bubbleScale: 1,
	bubbleWidth: 82,
	renderScale: 1,
	ttsEnabled: false,
	petTouchEnabled: true,
	petTouchEffects: true,
	petTouchSound: true,
	petTouchSpeech: true,
	lipSyncEnabled: false,
	ttsProvider: "fish",
	ttsApiKey: "",
	ttsBaseUrl: "https://api.fish.audio",
	ttsReferenceId: "",
	ttsModel: "s2.1-pro",
	ttsFormat: "mp3",
	ttsChunkLength: 120,
	ttsLatency: "balanced",
	ttsVolume: 1,
	bgmEnabled: false,
	bgmTrack: "random",
	bgmVolume: 0.35,
	sfxVolume: 0.5,
	dataseaBg: true,
	backgroundMode: "datasea",
	deepseaQuality: "balanced",
	uiFont: "system",
	timeAware: true,
	ambientEnabled: true,
	quietMode: "off",
	quietOn: false,
	cosyApiKey: "",
	cosyBaseUrl: "https://dashscope.aliyuncs.com",
	cosyModel: "cosyvoice-v3.5-flash",
	cosyVoice: "",
	cosyRate: 1.0,
	cosyCloneVoices: [],
	trimHistory: true,
	memoryLlmExtract: true,
	memoryRealtimeExtract: false,
	memoryAutoTuneExamples: false,
	memoryDiagnostics: false,
	memoryProfileInChat: false,
	smartRecall: true,
	emotionLlm: true,
	deepseekThinking: true,
	lookFlipX: false,
	lookFlipY: false,
	lookSens: 0.2,
	floatEnabled: false,
	floatBubbleW: 82,
	floatRenderScale: 2,
	/** 在线人数（匿名心跳）默认开：关掉后关于页不显示人数，也不发任何请求 */
	presenceEnabled: true,
}

export {createChatMessage} from "./history"
export type {ChatMsg, ChatContentPart} from "./history"
import {createChatHistory, type ChatMsg, type ChatContentPart} from "./history"

export interface ImagePickedResult {
	ok: boolean
	dataUrl?: string
	mime?: string
	width?: number
	height?: number
	size?: number
	message?: string
}

interface NoriChat {
	fetchModels: (baseUrl: string, apiKey: string) => void
	chat: (baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string) => void
	chatRequestForLook?: (requestId: string, baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string, lease: string) => void
	chatRequest?: (requestId: string, baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string) => void
	chatRequestWithMemory?: (requestId: string, baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string, token: string) => void
	chatRequestStop?: (requestId: string) => void
	chatStream: (baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string) => void
	chatStreamWithMemory?: (baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string, token: string) => void
	chatStreamWithMemoryReceipt?: (requestId: string, baseUrl: string, apiKey: string, model: string, messagesJson: string, thinkingMode: string, token: string) => void
	chatStop: () => void
	readFile: (name: string) => string
	readFileState?: (name: string) => string
	writeFile: (name: string, content: string) => string
	writeFileIfUnchanged?: (name: string, expected: string, content: string) => string
	appendMemory: (text: string) => string
	readMemory: () => string
	isStorageReady: () => boolean
	requestStoragePermission: () => void
	getStorageDir: () => string
	/** 公共目录直读可行性探针 (实机自查"卸载重装后读不到"用; 返回 JSON 字符串) */
	probePublicFiles: (name: string) => string
	/** 是否已获得「所有文件访问权限」(Android 11+; 读写公共目录要靠它) */
	hasAllFilesAccessJs: () => boolean
	/** 跳到系统设置里的「所有文件访问权限」页 */
	requestAllFilesAccess: () => void
	checkFishBalance: (apiKey: string, baseUrl: string) => void
	checkDeepSeekBalance: (apiKey: string, baseUrl: string) => void
	checkCosyBalance: (apiKey: string, baseUrl: string) => void
	listVoices: (apiKey: string, baseUrl: string) => void
	cosyTtsStream: (baseUrl: string, apiKey: string, model: string, voice: string, format: string, sampleRate: number, rate: number, text: string) => void
	ttsStop?: () => void
	cosyTtsStop: () => void
	/** 声音克隆: 系统文件选择器选音频 */
	pickVoiceFile: () => void
	/** 聊天图片：系统相册 */
	pickImageFile: (requestId: number) => void
	/** 聊天图片：调用系统相机 */
	captureImage: (requestId: number) => void
	/** 创建克隆音色 (内部完成上传) */
	createCloneVoice: (apiKey: string, targetModel: string, prefix: string) => void
	/** 查询克隆音色状态 */
	queryCloneVoice: (apiKey: string, voiceId: string) => void
	/** 悬浮窗: 是否有权限 */
	canFloat: () => boolean
	/** 悬浮窗: 打开权限设置页 */
	requestFloatPermission: () => void
	/** 悬浮窗: 启动 */
	showFloat: () => void
	/** 悬浮窗: 关闭 */
	hideFloat: () => void
	/** 悬浮窗: 记录开关状态 (原生, 退出时判断用) */
	setFloatEnabled: (enable: boolean) => void
	/** 悬浮窗聊天气泡: 关闭 */
	closeFloatBubble: () => void
	/** 悬浮窗: 设置渲染分辨率 (x) */
	setFloatRenderScale: (s: number) => void
	/** 在线人数: 匿名心跳 (结果回调 window.__noriPresenceRes)；apiKey = Supabase publishable key（旧后端传空串） */
	presencePing?: (url: string, id: string, version: string, apiKey: string) => void
	/** Restore the desktop pet's saved position and size. */
	resetFloatWindow?: () => void
}

declare global {
	interface Window {
		NoriChat?: NoriChat
	}
}

const bridge = (): NoriChat => {
	if (!window.NoriChat) throw new Error("NoriChat 未注入")
	return window.NoriChat
}



// 旧版会在保存其他设置时写入空白连接的默认地址。已有密钥不能自动换到另一家服务商。
const previousChatBase = "https://api.openai.com/v1"
const savedChatBase = (saved: Partial<Settings>): string => {
	const base = typeof saved.baseUrl === "string" ? saved.baseUrl.trim() : ""
	const hasKey = typeof saved.apiKey === "string" && !!saved.apiKey.trim()
	if (!base) return hasKey ? previousChatBase : DEFAULT_CHAT_BASE_URL
	if (base === previousChatBase && !hasKey && !saved.model) return DEFAULT_CHAT_BASE_URL
	return base
}

export const loadSettings = (): Settings => {
	try {
		const raw = bridge().readFile("settings.json")
		if (!raw) return {...DEFAULT_SETTINGS}
		const parsed = JSON.parse(raw)
		const merged = {...DEFAULT_SETTINGS, ...parsed, baseUrl: savedChatBase(parsed)} as Settings
		// 必须读取合并前的原值，否则默认 backgroundMode 会覆盖旧版的 false。
		merged.backgroundMode = normalizeBackgroundMode(parsed?.backgroundMode, parsed?.dataseaBg)
		merged.dataseaBg = merged.backgroundMode !== "off"
		merged.deepseaQuality = normalizeDeepseaQuality(parsed?.deepseaQuality)
		merged.renderScale = normalizeRenderScale((parsed as {renderScale?: unknown})?.renderScale, DEFAULT_SETTINGS.renderScale)
		merged.floatRenderScale = normalizeRenderScale((parsed as {floatRenderScale?: unknown})?.floatRenderScale, DEFAULT_SETTINGS.floatRenderScale)
		// 旧版是 string[], 读时统一归一化 (不能只靠类型断言)
		merged.cosyCloneVoices = normalizeCloneVoices((parsed as {cosyCloneVoices?: unknown})?.cosyCloneVoices)
		// 界面字体: 老设置文件没有这个字段 → 系统默认; 手改坏的值也归一到 system
		merged.uiFont = normalizeUiFont((parsed as {uiFont?: unknown})?.uiFont)
		merged.memoryProfileInChat = parsed?.memoryProfileInChat === true
		return merged
	} catch {
		return {...DEFAULT_SETTINGS}
	}
}

/** 通用文件读取 (记忆系统等使用) */
export const readFile = (name: string): string => {
	try { return bridge().readFile(name) } catch { return "" }
}

export type FileReadState = {status: "ok" | "missing"; content: string} | {status: "error"; message: string}
/** 新桥显式报告读取错误；旧桥兼容，但异常也不能伪装成空文件。 */
export const readFileState = (name: string): FileReadState => {
	try {
		const nori = bridge()
		if (!nori.readFileState) {
			const content = nori.readFile(name)
			if (typeof content !== "string") return {status: "error", message: "文件桥返回无效内容"}
			return {status: content ? "ok" : "missing", content}
		}
		const state = JSON.parse(nori.readFileState(name))
		if (["ok", "missing"].includes(state?.status) && typeof state.content === "string") return state
		return {status: "error", message: state?.message || "文件读取失败"}
	} catch { return {status: "error", message: "文件读取失败"} }
}

/** 通用文件写入; 返回是否成功 (原生返回 "ok" 或 "err:xxx"; 其他值一律视为失败,
 *  避免桥异常路径下 undefined 被误判成写盘成功)。
 *  失败时把**原生给的原因**打进 console —— 只报"失败"等于把原因丢了, 真机上无从定位。 */
export const writeFile = (name: string, content: string): boolean => {
	try {
		const raw = bridge().writeFile(name, content)
		if (raw !== "ok") console.error(`[writeFile] ${name} 写盘失败: ${raw}`)
		return raw === "ok"
	} catch (e) {
		console.error(`[writeFile] ${name} 写盘异常:`, e)
		return false
	}
}

/** 原生锁内校验旧快照再写入；旧桥/测试桥保留兼容降级。 */
export type FileWriteResult = {status: "ok" | "conflict" | "error"; reason?: string}
export const compareAndWriteFileDetailed = (name: string, expected: string, content: string): FileWriteResult => {
	try {
		const nori = bridge()
		if (nori.writeFileIfUnchanged) {
			const result = nori.writeFileIfUnchanged(name, expected, content)
			if (result === "ok" || result === "conflict") return {status: result}
			console.error(`[compareAndWriteFile] ${name}: ${result}`)
			return {status: "error", reason: typeof result === "string" ? result : "err:bridge"}
		}
		const state = readFileState(name)
		if (state.status === "error") return {status: "error", reason: "err:read"}
		if (state.content !== expected) return {status: "conflict"}
		const raw = nori.writeFile(name, content)
		return raw === "ok" ? {status: "ok"} : {status: "error", reason: raw}
	} catch (e) {
		console.error(`[compareAndWriteFile] ${name}:`, e)
		return {status: "error", reason: "err:bridge"}
	}
}
export const compareAndWriteFile = (name: string, expected: string, content: string): "ok" | "conflict" | "error" =>
	compareAndWriteFileDetailed(name, expected, content).status

/* ---------------- 自定义文案人设 (2026-10-01 用户要求) ----------------
 * 内置人设是 `nori-prompt.md`（打包进 APK、只读）；用户可以导入自己的提示词替代它。
 * 导入后**只存在本机的 `persona.md`**（与 settings.json 同一个目录，不上传、不进包）。
 * 口径：自定义非空 ⇒ 用它；自定义为空 / 读不到 ⇒ 回落到内置人设（等于没导入过）。
 * ⚠ 缓存是必需的：每次对话都会调 personaPrompt()，每轮读一次盘纯属浪费 —— 模块级缓存，
 *   写盘时清掉（`saveCustomPersona`）。 */
export const PERSONA_FILE = "persona.md"

export interface PersonaPickedResult {
	ok: boolean
	name?: string
	size?: number
	text?: string
	message?: string
}

/** 打开系统文件选择器选文本文件 (结果异步回调; 与选音频那条分开, 回调名不同) */
export const pickPersonaFile = (): Promise<PersonaPickedResult> =>
	new Promise((resolve) => {
		const W = window as unknown as {__noriPersonaPickedRes?: (json: string) => void}
		W.__noriPersonaPickedRes = (json) => {
			delete W.__noriPersonaPickedRes
			try { resolve(JSON.parse(json) as PersonaPickedResult) } catch { resolve({ok: false, message: "选择结果解析失败"}) }
		}
		const nori = (window as unknown as {NoriChat?: {pickPersonaFile?: () => void}}).NoriChat
		if (!nori || typeof nori.pickPersonaFile !== "function") {
			resolve({ok: false, message: "原生桥不支持文件选择 (请升级应用)"})
			return
		}
		try { nori.pickPersonaFile() } catch (e) { resolve({ok: false, message: `发起选择失败: ${String(e)}`}) }
	})

let imagePickBusy = false
let imagePickSeq = 0
const pickImageViaBridge = (method: "pickImageFile" | "captureImage"): Promise<ImagePickedResult> =>
	new Promise((resolve) => {
		if (imagePickBusy) { resolve({ok: false, message: "正在等待上一张图片"}); return }
		imagePickBusy = true
		const requestId = ++imagePickSeq
		const W = window as unknown as {
			__noriImagePickedRes?: (json: string) => void
			__noriImagePickTimeoutMs?: number
		}
		let settled = false
		let timeout: ReturnType<typeof setTimeout> | null = null
		const done = (result: ImagePickedResult): void => {
			if (settled) return
			settled = true
			if (timeout) clearTimeout(timeout)
			imagePickBusy = false
			delete W.__noriImagePickedRes
			resolve(result)
		}
		W.__noriImagePickedRes = (json) => {
			try {
				const result = JSON.parse(json) as ImagePickedResult & {requestId?: number}
				// 迟到的旧选择结果不能覆盖新选择。
				if (!result || result.requestId !== requestId) return
				if (result.ok && (typeof result.dataUrl !== "string" || result.dataUrl.length > 2_000_100
					|| !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.dataUrl))) {
					done({ok: false, message: "图片格式无效或过大，请重新选择"})
					return
				}
				done(result)
			} catch { done({ok: false, message: "图片结果解析失败"}) }
		}
		const nori = window.NoriChat
		if (!nori || typeof nori[method] !== "function") { done({ok: false, message: "原生桥不支持图片选择 (请升级应用)"}); return }
		// 相册/相机需要用户操作，留足时间；桥丢回包时也能恢复按钮。
		timeout = setTimeout(() => done({ok: false, message: "图片选择超时，请返回后重新选择"}), W.__noriImagePickTimeoutMs ?? 300_000)
		try { nori[method](requestId) } catch (e) { done({ok: false, message: `发起图片选择失败: ${String(e)}`}) }
	})

export const pickImageFile = (): Promise<ImagePickedResult> => pickImageViaBridge("pickImageFile")
export const captureImage = (): Promise<ImagePickedResult> => pickImageViaBridge("captureImage")

let customPersonaCache: string | null = null
const personaRevisionKey = "nori.character.revision.v1"
let personaRevision: string | null = null

/** 读自定义人设 (没导入过 / 读不到 ⇒ 空串)。带模块级缓存, 避免每轮对话读盘 */
export const loadCustomPersona = (): string => {
	try {
		const revision = localStorage.getItem(personaRevisionKey)
		if (revision !== personaRevision) { customPersonaCache = null; personaRevision = revision }
	} catch { /* 当前窗口继续使用已有缓存。 */ }
	if (customPersonaCache !== null) return customPersonaCache
	customPersonaCache = readFile(PERSONA_FILE).trim()
	return customPersonaCache
}

/** 保存自定义人设 (写盘 + 清缓存)。传空串 = 恢复内置: 只是把文件内容清空, 不删文件 */
export const saveCustomPersona = (text: string, onlyIfEmpty = false): boolean => {
	const saved = onlyIfEmpty ? compareAndWriteFile(PERSONA_FILE, "", text) === "ok" : writeFile(PERSONA_FILE, text)
	if (!saved) { customPersonaCache = null; return false }
	customPersonaCache = text.trim()
	try {
		personaRevision = Date.now() + "-" + Math.random().toString(36).slice(2)
		localStorage.setItem(personaRevisionKey, personaRevision)
	} catch { /* 旧环境由重启后重新读取。 */ }
	return true
}

/** 本轮该用的人设: **自定义优先**, 没有自定义才用内置 —— 三处注入点统一走这里 */
export const personaPrompt = (): string => loadCustomPersona()

/* ---------------- 官方人设文案下载 (2026-10-14 用户要求) ----------------
 * 人设**不在包里**（内置 `nori-prompt.md` 已于 2026-10-01 删除），新用户本来只能去群里要一份。
 * 用户点击下载后，从静态托管读取并校验 .md 文件。
 * 源与模型/音效是同一套（PinMe / IPFS 静态子域，见 gateway/api.ts、sfx.ts），换源只改这一行。 */
export const PERSONA_DOWNLOAD_URL = "https://c8b197e2.pinme.dev"

/** 下载源主机名（**从 URL 推出来**，不手写第二份 —— 手写两份就会漂移，见 2026-10-16 自查）。
 *  两个用途：
 *  ① 报错文案里带上它，让用户能自己去浏览器试（判断是"网络不通"还是"App 的问题"）；
 *  ② 与原生侧的**子资源白名单**对齐 —— `WebAssets.ALLOWED_SUBRESOURCE_DOMAINS`（pinme.dev 及其子域）
 *     必须覆盖这个主机，否则 WebView 的 shouldInterceptRequest 会把请求回成空响应，前端只会看到
 *     `TypeError: Failed to fetch`（2026-10-15 实机踩过；verify-apk-bundle 有断言）。
 *  ⚠ 换下载源时改上面那一行就够了（主机名自动跟随）。 */
export const PERSONA_DOWNLOAD_HOST = ((): string => {
	try {
		return new URL(PERSONA_DOWNLOAD_URL).host
	} catch {
		return PERSONA_DOWNLOAD_URL
	}
})()

/** 人设文案大小上限: 与「导入文件」同口径（200KB） */
export const PERSONA_MAX_BYTES = 200 * 1024

/** 下载超时: 静态小文件正常一两秒；挂住也不能让按钮永远转 */
const PERSONA_DOWNLOAD_TIMEOUT_MS = 30_000

export interface PersonaDownloadResult {
	ok: boolean
	/** 下载到的正文（ok = true 时一定有） */
	text?: string
	bytes?: number
	message?: string
}

/** 下载官方人设文案: 只**取文本并校验**, 不落盘（存不存由调用方决定）。
 *  三道校验防的是"把错误页当人设存进去": HTTP 正常 / 非空且不超 200KB / 不像 HTML 且确实是 Nori 的人设。 */
export const downloadOfficialPersona = async (): Promise<PersonaDownloadResult> => {
	const ctl = new AbortController()
	const timer = setTimeout(() => ctl.abort(), PERSONA_DOWNLOAD_TIMEOUT_MS)
	try {
		const res = await fetch(PERSONA_DOWNLOAD_URL, {signal: ctl.signal, cache: "no-store"})
		if (!res.ok) return {ok: false, message: `下载失败: HTTP ${res.status}`}
		const text = (await res.text()).trim()
		if (!text) return {ok: false, message: "下载到的文件是空的, 没有可当人设的内容"}
		const bytes = new TextEncoder().encode(text).length
		if (bytes > PERSONA_MAX_BYTES) return {ok: false, message: `文件太大（${Math.round(bytes / 1024)}KB, 上限 200KB）`}
		if (text.startsWith("<") || /<html[\s>]/i.test(text.slice(0, 2000))) {
			return {ok: false, message: "下载到的是网页而不是人设文案（源站可能返回了错误页）"}
		}
		if (!text.includes("Nori")) return {ok: false, message: "下载到的内容不像 Nori 的人设文案, 已放弃（没有写入）"}
		return {ok: true, text, bytes}
	} catch (e) {
		const err = e as Error
		/* WebView 里"网络层失败"和"接口返回错误"在 JS 里长得完全不一样：
		 * 域名解析不了 / 被墙 / 被壳拦掉都是 `TypeError: Failed to fetch`（一句英文，用户看不懂），
		 * 超时是 AbortError。分开说，并带上源主机 —— 用户可以直接在浏览器打开它验证。 */
		const msg = err?.name === "AbortError"
			? `下载超时（${PERSONA_DOWNLOAD_HOST} 连不上？国内可能需要魔法）`
			: err instanceof TypeError
				? `连不上下载源 ${PERSONA_DOWNLOAD_HOST}（网络被拦或需要魔法；可先用浏览器打开这个地址试试）`
				: (err?.message ?? String(e))
		return {ok: false, message: `下载失败: ${msg}`}
	} finally {
		clearTimeout(timer)
	}
}

/** 保存全部设置, 返回原生 writeFile 的**原始返回** ("ok" / "err:xxx")。
 *  单独开这个入口是为了把真实原因带到界面: 只压成布尔会让 err:insert / err:stream /
 *  SecurityException 全变成一句"存储不可写", 真机上完全没法定位 (2026-09-22 踩过)。
 *  ⚠️ 不要用本函数替换 saveSettings —— T17/A6 守着"写盘失败不许谎报成功"的不变量。 */
export const saveSettingsRaw = (s: Settings): string => {
	try {
		return String(bridge().writeFile("settings.json", JSON.stringify(s)))
	} catch (e) {
		return `err:throw:${(e as Error)?.message ?? String(e)}`
	}
}

/** 保存全部设置。@returns 是否真的写入成功 —— 设置写失败是"用户改了却重启后没了",
 *  调用方 (App 的 persistSettings) 需要据此提示, 不能静默吞掉。 */
export const saveSettings = (s: Settings): boolean => saveSettingsRaw(s) === "ok"



/** Main and Bubble share a CAS-backed chat journal. */
export const {
	loadChat, persistChat, flushChatPersist, acceptChatMessage, discardChatMessages, getChatPersistError, updateChatMemoryWork, appendReplyAlternative,
	setChatTrimCutoff, readChatTrimmedCount, readTrimmedExperienceProofs, trimChatPrefix, __resetChatCutoffForTest,
} = createChatHistory({
	read: () => readFileState("chat.json"),
	compareAndWrite: (expected, content) => compareAndWriteFileDetailed("chat.json", expected, content),
})

/** 将内部消息统一转换为 OpenAI 兼容的文本/多模态消息。 */
const toApiMessage = (message: ChatMsg): {role: ChatMsg["role"]; content: string | ChatContentPart[]} => ({
	role: message.role,
	content: message.parts?.length ? message.parts : message.content,
})

export interface ChatRequestOptions {
	lookLease?: string
	usage?: Task
	/** 只由用户对话入口启用；记忆、日记等辅助请求保持原有契约。 */
	timeAware?: boolean
	signal?: AbortSignal
	/** 在队列真正执行时刷新记忆；不修改 UI 历史。 */
	prepareMessages?: () => ChatMsg[] | Promise<ChatMsg[]>
	onDispatched?: (messages: ChatMsg[]) => void
	/** Remote acceptance evidenced by a successful HTTP response or a valid reply. */
	onAccepted?: (messages: ChatMsg[]) => void
	/** Successful transport terminal event, independent of what the page displayed. */
	onReplyCompleted?: (content: string) => void
	/** 字符预算是保守上限，并非精确 token 数。最新用户消息超限时明确报错。 */
	inputCharBudget?: number
	prioritySystemMessage?: (message: ChatMsg) => boolean
	optionalSystemMessage?: (message: ChatMsg) => boolean
	auxiliarySystemMessage?: (message: ChatMsg) => boolean
	memoryDispatchToken?: (messages: readonly ChatMsg[]) => string | undefined
}

const apiTextChars = (messages: ReturnType<typeof toApiMessage>[]): number => messages.reduce((n, m) => n + 80 +
	(typeof m.content === "string" ? m.content.length : m.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0)), 0)

export const budgetChatMessages = (messages: ChatMsg[], budget: number, timeAware = false,
	prioritySystemMessage?: ChatRequestOptions["prioritySystemMessage"], optionalSystemMessage?: ChatRequestOptions["optionalSystemMessage"],
	auxiliarySystemMessage?: ChatRequestOptions["auxiliarySystemMessage"]): ChatMsg[] => {
	const out = [...messages]
	const firstRemovableSystem = out[0]?.role === "system" && !auxiliarySystemMessage?.(out[0]) ? 1 : 0
	const chars = (): number => apiTextChars(buildApiMessages(out, {timeAware}))
	while (chars() > budget) {
		const lastUser = out.map((m, i) => m.role === "user" ? i : -1).filter(i => i >= 0).pop() ?? -1
		let idx = out.findIndex(m => optionalSystemMessage?.(m))
		if (idx < 0) idx = out.findIndex((m, i) => m.role !== "system" && i < lastUser)
		if (idx < 0) idx = out.findIndex((m, i) => m.role === "system" && i >= firstRemovableSystem && !prioritySystemMessage?.(m))
		if (idx < 0) idx = out.findIndex((m, i) => m.role === "system" && i >= firstRemovableSystem)
		if (idx < 0) throw new Error("本次消息超过上下文预算，请分段发送")
		out.splice(idx, 1)
	}
	return out
}
const prepareChatMessages = async (messages: ChatMsg[], options?: ChatRequestOptions): Promise<ChatMsg[]> => {
	const signal = options?.signal
	const fresh = await new Promise<ChatMsg[]>((resolve, reject) => {
		let settled = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const finish = (value?: ChatMsg[], error?: Error): void => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			signal?.removeEventListener("abort", abort)
			if (error) reject(error)
			else resolve(value!)
		}
		const abort = (): void => finish(undefined, new Error("已停止"))
		if (signal?.aborted) { abort(); return }
		signal?.addEventListener("abort", abort, {once: true})
		timer = setTimeout(() => finish(undefined, new Error("准备消息超时，请重试")),
			(window as unknown as {__noriPrepareTimeoutMs?: number}).__noriPrepareTimeoutMs ?? 30_000)
		// Both late resolutions and rejections are consumed, but cannot dispatch a request.
		Promise.resolve().then(() => {
			if (settled) return messages
			return options?.prepareMessages?.() ?? messages
		}).then(value => finish(value), error => finish(undefined, error instanceof Error ? error : new Error(String(error))))
	})
	// 使用最终文本 parts、实际时间标签和每消息协议预留；图片资源另行约束。
	return options?.inputCharBudget ? budgetChatMessages(fresh, options.inputCharBudget, options.timeAware,
		options.prioritySystemMessage, options.optionalSystemMessage, options.auxiliarySystemMessage) : fresh
}

/** 在队列真正发起请求时组装，不改动 UI 消息或落盘正文。 */
const buildApiMessages = (messages: ChatMsg[], options?: ChatRequestOptions): ReturnType<typeof toApiMessage>[] => {
	if (!options?.timeAware) return messages.map(toApiMessage)
	const result = messages.map(message => {
		const api = toApiMessage(message)
		if (message.role === "system") return api
		const label = isValidTimestamp(message.ts)
			? `【消息发送时间】${formatMessageTime(message.ts, message.utcOffsetMinutes)}\n`
			: "【消息发送时间未记录】\n"
		if (typeof api.content === "string") return {...api, content: label + api.content}
		const firstText = api.content.findIndex(part => part.type === "text")
		const parts = api.content.map((part, i) => part.type === "text" && i === firstText ? {...part, text: label + part.text} : part)
		if (firstText < 0) parts.unshift({type: "text", text: label.trimEnd()})
		return {...api, content: parts}
	})
	const latestUser = messages.map((m, i) => m.role === "user" ? i : -1).filter(i => i >= 0).pop() ?? -1
	const previousConversation = latestUser > 0
		? [...messages.slice(0, latestUser)].reverse().find(m => m.role !== "system")
		: undefined
	const now = new Date()
	const gapMs = previousConversation && isValidTimestamp(previousConversation.ts) && isValidTimestamp(messages[latestUser]?.ts)
		? Math.max(0, messages[latestUser].ts! - previousConversation.ts!)
		: 0
	// 动态时间位于人格及其他前置 system 块之后，历史消息之前，保持稳定的提示词前缀。
	const firstConversation = result.findIndex(m => m.role !== "system")
	result.splice(firstConversation < 0 ? result.length : firstConversation, 0, {role: "system", content: localTimeBlock(now, gapMs)})
	return result
}

export const readMemory = (): string => {
	try { return bridge().readMemory() } catch { return "" }
}

export const appendMemory = (text: string): void => {
	try { if (text.trim()) bridge().appendMemory(text.trim()) } catch {  }
}



export const isStorageReady = (): boolean => {
	try { return !!bridge().isStorageReady() } catch { return false }
}

export const requestStoragePermission = (): void => {
	try { bridge().requestStoragePermission() } catch {  }
}

export const getStorageDir = (): string => {
	try { return bridge().getStorageDir() } catch { return "Download/DeepEr" }
}

/**
 * **公共目录直读探针** (实机自查): 返回 JSON 字符串, 说明某个文件在
 * MediaStore 是否可见 / 磁盘上是否存在 / 能否直读 / 目录内容列表。
 * 用途: 定位"卸载重装后读不到原有数据" —— 是 MediaStore 行没了, 还是直读被系统挡住。
 */
export const probePublicFiles = (name: string): string => {
	try { return bridge().probePublicFiles(name) } catch (e) { return `err:${String(e)}` }
}

/** 是否已获得「所有文件访问权限」(Android 11+): 拿到后读写公共目录走文件路径, 不受 MediaStore 隔离 */
export const hasAllFilesAccess = (): boolean => {
	try { return !!bridge().hasAllFilesAccessJs() } catch { return false }
}

/** 跳到系统设置里的「所有文件访问权限」页 (授予后返回应用即可生效) */
export const requestAllFilesAccess = (): void => {
	try { bridge().requestAllFilesAccess() } catch { /* 忽略 */ }
}



export interface ModelsResult {
	ok: boolean
	models?: string[]
	message?: string
}


declare global {
	interface Window {
		__noriModelsRes?: (json: string) => void
		__noriChatRes?: (json: string) => void
		__noriFishBalanceRes?: (json: string) => void
		__noriDeepseekBalanceRes?: (json: string) => void
		__noriCosyBalanceRes?: (json: string) => void
		__noriVoicesRes?: (json: string) => void
		/** 测试钩子: 覆盖桥调用超时 (毫秒) */
		__noriBridgeTimeoutMs?: number
	}
}

/** 桥调用超时 (FE-M2): 原生不回包时 Promise 永不 settle, UI 永久转圈 ——
 *  元数据类调用 (模型/余额/音色) 统一加超时兜底. 下载/聊天/克隆语义不同不加. */
const bridgeTimeoutMs = (): number =>
	(window as unknown as {__noriBridgeTimeoutMs?: number}).__noriBridgeTimeoutMs ?? 12_000

export const fetchModels = (baseUrl: string, apiKey: string): Promise<ModelsResult> =>
	new Promise((resolve) => {
		if (window.__noriModelsRes) {
			resolve({ok: false, message: "正在读取模型列表，请稍后重试"})
			return
		}
		let settled = false
		const done = (r: ModelsResult): void => {
			if (settled) return
			settled = true
			delete window.__noriModelsRes
			resolve(r)
		}
		window.__noriModelsRes = (json) => {
			try { done(JSON.parse(json)) } catch { done({ok: false, message: "响应解析失败"}) }
		}
		setTimeout(() => done({ok: false, message: "请求超时, 请检查网络后重试"}), bridgeTimeoutMs())
		try { bridge().fetchModels(baseUrl, apiKey) } catch { done({ok: false, message: "NoriChat 未注入"}) }
	})

export interface BalanceResult {
	ok: boolean
	credit?: string
	hasFreeCredit?: boolean
	isAvailable?: boolean
	balance?: string
	message?: string
}


export const checkFishBalance = (baseUrl: string, apiKey: string): Promise<BalanceResult> =>
	new Promise((resolve) => {
		let settled = false
		const done = (r: BalanceResult): void => {
			if (settled) return
			settled = true
			delete window.__noriFishBalanceRes
			resolve(r)
		}
		window.__noriFishBalanceRes = (json) => {
			try { done(JSON.parse(json)) } catch { done({ok: false, message: "响应解析失败"}) }
		}
		setTimeout(() => done({ok: false, message: "请求超时, 请检查网络后重试"}), bridgeTimeoutMs())
		try { bridge().checkFishBalance(apiKey, baseUrl) } catch { done({ok: false, message: "NoriChat 未注入"}) }
	})


export const checkDeepSeekBalance = (baseUrl: string, apiKey: string): Promise<BalanceResult> =>
	new Promise((resolve) => {
		let settled = false
		const done = (r: BalanceResult): void => {
			if (settled) return
			settled = true
			delete window.__noriDeepseekBalanceRes
			resolve(r)
		}
		window.__noriDeepseekBalanceRes = (json) => {
			try { done(JSON.parse(json)) } catch { done({ok: false, message: "响应解析失败"}) }
		}
		setTimeout(() => done({ok: false, message: "请求超时, 请检查网络后重试"}), bridgeTimeoutMs())
		try { bridge().checkDeepSeekBalance(apiKey, baseUrl) } catch { done({ok: false, message: "NoriChat 未注入"}) }
	})

export const checkCosyBalance = (baseUrl: string, apiKey: string): Promise<BalanceResult> =>
	new Promise((resolve) => {
		let settled = false
		const done = (r: BalanceResult): void => {
			if (settled) return
			settled = true
			delete window.__noriCosyBalanceRes
			resolve(r)
		}
		window.__noriCosyBalanceRes = (json) => {
			try { done(JSON.parse(json)) } catch { done({ok: false, message: "响应解析失败"}) }
		}
		setTimeout(() => done({ok: false, message: "请求超时, 请检查网络后重试"}), bridgeTimeoutMs())
		try { bridge().checkCosyBalance(apiKey, baseUrl) } catch { done({ok: false, message: "NoriChat 未注入"}) }
	})

export interface VoiceInfo {
	id: string
	title: string
}

export interface VoicesResult {
	ok: boolean
	voices?: VoiceInfo[]
	message?: string
}


export const fetchVoices = (baseUrl: string, apiKey: string): Promise<VoicesResult> =>
	new Promise((resolve) => {
		let settled = false
		const done = (r: VoicesResult): void => {
			if (settled) return
			settled = true
			delete window.__noriVoicesRes
			resolve(r)
		}
		window.__noriVoicesRes = (json) => {
			try { done(JSON.parse(json)) } catch { done({ok: false, message: "响应解析失败"}) }
		}
		setTimeout(() => done({ok: false, message: "请求超时, 请检查网络后重试"}), bridgeTimeoutMs())
		try { bridge().listVoices(apiKey, baseUrl) } catch { done({ok: false, message: "NoriChat 未注入"}) }
	})

export interface ChatResult {
	ok: boolean
	content?: string
	message?: string
}

/** Native non-stream calls share one callback; a missing callback must not stall the queue. */
const CHAT_TOTAL_TIMEOUT_MS = 90_000

export const sendChat = (
	baseUrl: string,
	apiKey: string,
	model: string,
	messages: ChatMsg[],
	thinking = false,
	options?: ChatRequestOptions,
): Promise<ChatResult> => {
	if (!apiKey.trim()) return Promise.resolve({ok: false, message: "请先在设置里填写 API Key"})
	if (!model.trim()) return Promise.resolve({ok: false, message: "请先在设置里选择模型"})
	// 串行队列: 非流式调用 (记忆提取/总结/日记/语义召回) 共用 __noriChatRes 单例回调,
	// 并发会互相覆盖导致丢响应 → 排队逐个执行
	return enqueueChat(async () => {
		if (options?.signal?.aborted) return Promise.resolve({ok: false, message: "已停止"})
		let ready: ChatMsg[]
		let payload: string
		let memoryToken: string | undefined
		try {
			ready = await prepareChatMessages(messages, options)
			payload = JSON.stringify(buildApiMessages(ready, options))
			memoryToken = options?.memoryDispatchToken?.(ready)
		}
		catch (e) { return {ok: false, message: e instanceof Error ? e.message : String(e)} }
		if (options?.signal?.aborted) return {ok: false, message: "已停止"}
		return new Promise<ChatResult>((resolve) => {
			const nori = bridge()
			const requestId = `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`
			const cancellable = typeof nori.chatRequest === "function"
			let settled = false
			let accepted = false
			let timeout: ReturnType<typeof setTimeout> | null = null
			const done = (result: ChatResult): void => {
				if (settled) return
				settled = true
				if (timeout) { clearTimeout(timeout); timeout = null }
				options?.signal?.removeEventListener("abort", onAbort)
				if (window.__noriChatRes === onResult) delete window.__noriChatRes
				if (window.__noriChatAccepted === onAccepted) delete window.__noriChatAccepted
				resolve(result)
			}
			const notifyAccepted = (): void => {
				if (accepted) return
				accepted = true
				safeUiCallback(() => options?.onAccepted?.(ready))
			}
			const onAccepted = (id: string): void => {
				if (id === requestId && !settled && !options?.signal?.aborted) notifyAccepted()
			}
			const onAbort = (): void => {
				if (cancellable) {
					done({ok: false, message: "已停止"})
					try { nori.chatRequestStop?.(requestId) } catch { /* 取消失败仍忽略迟到响应 */ }
				}
			}
			const onResult = (json: string): void => {
				if (settled) return
				try {
					const result = JSON.parse(json)
					if (cancellable && result.requestId !== requestId) return
					if (options?.signal?.aborted) return done({ok: false, message: "已停止"})
					done(result)
					if (result.ok === true && typeof result.content === "string") {
						notifyAccepted()
						safeUiCallback(() => options?.onReplyCompleted?.(result.content))
					}
				} catch { done({ok: false, message: "响应解析失败"}) }
			}
			window.__noriChatRes = onResult
			if (memoryToken !== undefined && options?.onAccepted) window.__noriChatAccepted = onAccepted
			options?.signal?.addEventListener("abort", onAbort, {once: true})
			timeout = setTimeout(() => {
				done({ok: false, message: "请求超时, 请检查网络后重试"})
				if (cancellable) { try { nori.chatRequestStop?.(requestId) } catch { /* 忽略 */ } }
			}, CHAT_TOTAL_TIMEOUT_MS)
			try {
				labelRequest(options?.usage, ready.some(m => !!m.parts?.some(part => part.type === "image_url")))
				if (options?.lookLease) {
					if (!nori.chatRequestForLook || !cancellable) return done({ok: false, message: "当前版本无法核验共享授权，请手动选图"})
					nori.chatRequestForLook(requestId, baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking), options.lookLease)
				} else if (memoryToken !== undefined) {
					if (!nori.chatRequestWithMemory || !cancellable) throw new Error("记忆发送校验不可用")
					nori.chatRequestWithMemory(requestId, baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking), memoryToken)
				}
				else if (cancellable) nori.chatRequest!(requestId, baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking))
				else nori.chat(baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking))
				if (memoryToken === undefined) safeUiCallback(() => options?.onDispatched?.(ready))
			} catch (error) {
				done({ok: false, message: error instanceof RangeError ? error.message : "请求失败"})
			}
		})
	})
}

/** 非流式聊天串行队列 (防 __noriChatRes 单例回调被并发覆盖) */
let chatQueue: Promise<unknown> = Promise.resolve()
const enqueueChat = <T,>(task: () => Promise<T>): Promise<T> => {
	const run = chatQueue.then(task, task) // 无论前一个成败都继续
	chatQueue = run.catch(() => { /* 吞掉队列错误, 防止断链 */ })
	return run
}

/**
 * DeepSeek 思考模式: **开关是唯一口径**, 且两个方向都要**显式**告诉服务端。
 *
 * ## 为什么"不传"不等于"关"（2026-10-02, 用户指定默认**开**）
 * 官方文档写明「思考模式**默认打开**，且 effort 默认为 `high`」（见
 * https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/ ）。旧实现只在开关打开时传
 * `thinking:{type:"enabled"}`，关的时候**什么都不传** —— 服务端照样按默认思考。
 * 也就是说设置里那个开关以前是**单向**的：能开、不能关。现在两个方向都显式传。
 *
 * ## 返回值的三态（对应原生侧要不要写这个字段）
 * - `"enabled"`  → 传 `thinking:{type:"enabled"}`（默认值, 见 DEFAULT_SETTINGS）
 * - `"disabled"` → 传 `thinking:{type:"disabled"}`（用户手动关掉时）
 * - `""`         → **不传**：非 DeepSeek 端点, 这个字段是 DeepSeek 专有扩展,
 *                  绝不能塞给 OpenAI 等其它提供商（可能直接 400）。
 */
export const resolveThinking = (baseUrl: string, thinking: boolean): "" | "enabled" | "disabled" =>
	/deepseek/i.test(baseUrl) ? (thinking ? "enabled" : "disabled") : ""

/* ---------------- 流式聊天 (SSE) ---------------- */

export interface StreamChatCallbacks {
	/** 每次收到文本增量 */
	onDelta: (delta: string) => void
	/** 流结束 (content 为完整回复) */
	onDone: (content: string) => void
	/** 失败 */
	onError: (message: string) => void
}

/**
 * 流式聊天的可等待终态。
 *
 * 为什么不复用 UI 回调当完成信号: 页面侧的 `resolve()` 曾经写在 `onDone`/`onError` 里,
 * 于是「UI 渲染抛错」会被误当成「业务没结束」—— 外层 `await` 永不 settle, 界面永久卡死。
 * 现在传输终态由服务自己给出, UI 回调只负责显示。
 */
export interface StreamChatResult {
	/** 正常结束 */
	ok: true
	/** 完整回复 (已含标记, 与 onDone 一致) */
	content: string
	/** 是否为本地取消 */
	cancelled: false
}

export interface StreamChatFailure {
	ok: false
	content: string
	/** 是否为本地取消 (signal abort / 原生"已停止") */
	cancelled: boolean
	/** 失败原因, 与 onError 的第一个参数一致 */
	message: string
}

export type StreamChatOutcome = StreamChatResult | StreamChatFailure

/**
 * UI 回调统一隔离：显示层抛错不能影响传输终态、也不能阻塞队列释放。
 * 模块级是为了给"压根没进队列"的早退分支（缺 Key / 缺模型）复用。
 */
const safeUiCallback = (fn: () => void): void => {
	try { fn() } catch (e) { console.error("[chat] UI 回调抛错（已隔离，不影响本次请求完成）", e) }
}

declare global {
	interface Window {
		__noriChatDelta?: (delta: string) => void
		__noriChatDone?: (json: string) => void
		__noriChatError?: (json: string) => void
		__noriChatDispatched?: () => void
		__noriChatAccepted?: (requestId: string) => void
		__noriChatStreamAccepted?: (requestId: string) => void
	}
}

/** 流式"空闲看门狗" (ms): 距上次收到 delta 超过该时长即判失败。
 *  为什么必须有: window.__noriChatDelta/Done/Error 是全局单例回调, 原生桥一旦"调用成功但
 *  永不回包"(进程被回收/断流/原生异常), 那一路 Promise 永不 settle →
 *  streamQueue 被永久卡住 → **之后所有消息都发不出去, 只能重启 App** (已实测复现)。
 *  做成"空闲"而非"总时长"看门狗: 每收到一个 delta 就重置, 长回复不会被误杀。
 *  30s 足够宽裕 —— 正常流式不会 30 秒一个字都不吐。 */
const STREAM_IDLE_TIMEOUT_MS = 30_000
const streamIdleTimeoutMs = (): number =>
	(window as unknown as {__noriStreamTimeoutMs?: number}).__noriStreamTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS

/**
 * 流式聊天: 优先走原生 SSE 桥; 桥不可用时回退非流式 (一次返回全文).
 * @param signal 本地取消信号: abort 时立即结束 (并通知原生桥 chatStop)
 */
/** 流式串行队列: window.__noriChatDelta/Done/Error 是全局单例回调, 且原生 chatToken
 *  只把回包发给"最近一次" chatStream —— 并发两路流式 (如触摸触发对话 + 手动发送)
 *  会互相覆盖回调, 先结束的一方把另一方的回调 delete 掉 → 丢回复/永久挂起.
 *  与非流式 enqueueChat 同思路: 排队逐个执行, 前一路结束 (done/error/abort/超时) 才发下一路. */
let streamQueue: Promise<unknown> = Promise.resolve()

export const sendChatStream = (
	baseUrl: string,
	apiKey: string,
	model: string,
	messages: ChatMsg[],
	callbacks: StreamChatCallbacks,
	thinking = false,
	signal?: AbortSignal,
	options?: ChatRequestOptions,
): Promise<StreamChatOutcome> => {
	signal = signal ?? options?.signal
	// 配置缺失这类"根本没进队列"的失败也要给出可等待终态, 否则页面 await 会挂住。
	if (!apiKey.trim()) {
		safeUiCallback(() => callbacks.onError("请先在设置里填写 API Key"))
		return Promise.resolve({ok: false, content: "", cancelled: false, message: "请先在设置里填写 API Key"})
	}
	if (!model.trim()) {
		safeUiCallback(() => callbacks.onError("请先在设置里选择模型"))
		return Promise.resolve({ok: false, content: "", cancelled: false, message: "请先在设置里选择模型"})
	}
	const task = async (): Promise<StreamChatOutcome> => {
		let ready: ChatMsg[] = messages
		let payload = ""
		let memoryToken: string | undefined
		if (window.NoriChat && typeof window.NoriChat.chatStream === "function") {
			try {
				if (signal?.aborted) throw new Error("已停止")
				ready = await prepareChatMessages(messages, {...options, signal})
				payload = JSON.stringify(buildApiMessages(ready, options))
				memoryToken = options?.memoryDispatchToken?.(ready)
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e)
				safeUiCallback(() => callbacks.onError(message))
				return {ok: false, content: "", cancelled: !!signal?.aborted, message}
			}
		}
		return new Promise<StreamChatOutcome>((resolveTask) => {
			let idleTimer: ReturnType<typeof setTimeout> | null = null
			let settled = false
			/**
			 * 唯一的完成出口。**必须幂等**: 迟到回包/重复回调/UI 抛错都不得二次 resolve,
			 * 否则队列会被解锁两次而放进不该放的请求。
			 */
			const finish = (outcome: StreamChatOutcome): void => {
				if (settled) return
				settled = true
				if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
				resolveTask(outcome)
			}
			/** UI 回调用独立的 try/catch 包住: 显示层出错不能影响传输终态和队列释放。 */
			const safeCallback = safeUiCallback
			const nori = window.NoriChat
			if (signal?.aborted) {
				finish({ok: false, content: "", cancelled: true, message: "已停止"})
				safeCallback(() => callbacks.onError("已停止"))
				return
			}
			if (nori && typeof nori.chatStream === "function") {
				const requestId = `stream-${Date.now()}-${Math.random().toString(36).slice(2)}`
				let accepted = false
				const cleanup = () => {
					if (window.__noriChatDelta === onDelta) delete window.__noriChatDelta
					if (window.__noriChatDone === onDone) delete window.__noriChatDone
					if (window.__noriChatError === onError) delete window.__noriChatError
					if (window.__noriChatDispatched === onDispatched) delete window.__noriChatDispatched
					if (window.__noriChatStreamAccepted === onStreamAccepted) delete window.__noriChatStreamAccepted
					signal?.removeEventListener("abort", onAbort)
				}
				const onAbort = () => {
					if (settled) return
					// 本地取消: 顺手通知原生断流 (否则原生会把整个 SSE 拉完, 白耗流量);
					// 即使原生桥丢弃过期回包, 这里也能正常结束
					finish({ok: false, content: "", cancelled: true, message: "已停止"})
					cleanup()
					try { nori.chatStop?.() } catch { /* 忽略 */ }
					safeCallback(() => callbacks.onError("已停止"))
				}
				/** 重置空闲看门狗: 起跑时与每收到一个 delta 时各调一次 */
				const armIdleWatchdog = (): void => {
					if (idleTimer) clearTimeout(idleTimer)
					idleTimer = setTimeout(() => {
						idleTimer = null
						cleanup()
						const msg = "响应超时（长时间没有数据）"
						finish({ok: false, content: "", cancelled: false, message: msg})
						safeCallback(() => callbacks.onError(msg))
					}, streamIdleTimeoutMs())
				}
				const onDelta = (delta: string): void => {
					if (settled) return
					armIdleWatchdog()   // 有数据 → 重置看门狗, 长回复不会被误杀
					safeCallback(() => callbacks.onDelta(delta))
				}
				const onDone = (json: string): void => {
					if (settled) return
					// 坏格式是传输失败，不能伪装为合法空回复。
					let content = ""
					let replyComplete = true
					try {
						const r = JSON.parse(json) as {ok?: boolean; content?: string; replyComplete?: boolean}
						if (r.ok === false || typeof r.content !== "string") throw new Error("响应解析失败")
						content = r.content
						replyComplete = r.replyComplete !== false
					} catch {
						cleanup()
						finish({ok: false, content: "", cancelled: false, message: "响应解析失败"})
						safeCallback(() => callbacks.onError("响应解析失败"))
						return
					}
					cleanup()
					finish({ok: true, content, cancelled: false})
					notifyAccepted()
					if (replyComplete) safeCallback(() => options?.onReplyCompleted?.(content))
					safeCallback(() => callbacks.onDone(content))
				}
				const onError = (json: string): void => {
					if (settled) return
					cleanup()
					let message = "请求失败"
					try {
						const r = JSON.parse(json) as {message?: string}
						message = r.message ?? "请求失败"
					} catch { message = "请求失败" }
					finish({ok: false, content: "", cancelled: message === "已停止", message})
					safeCallback(() => callbacks.onError(message))
				}
				window.__noriChatDelta = onDelta
				window.__noriChatDone = onDone
				window.__noriChatError = onError
				const onDispatched = (): void => {
					if (settled || window.__noriChatDispatched !== onDispatched) return
					delete window.__noriChatDispatched
					safeCallback(() => options?.onDispatched?.(ready))
				}
				const notifyAccepted = (): void => {
					if (accepted) return
					accepted = true
					safeCallback(() => options?.onAccepted?.(ready))
				}
				const onStreamAccepted = (id: string): void => {
					if (id !== requestId || settled || signal?.aborted) return
					notifyAccepted()
					onDispatched()
				}
				if (signal) {
					if (signal.aborted) { onAbort(); return }
					signal.addEventListener("abort", onAbort)
				}
				armIdleWatchdog()
				try {
					labelRequest(options?.usage, ready.some(m => !!m.parts?.some(part => part.type === "image_url")))
					if (memoryToken !== undefined) {
						const thinkingMode = resolveThinking(baseUrl, thinking)
						window.__noriChatDispatched = onDispatched
						if (nori.chatStreamWithMemoryReceipt) {
							window.__noriChatStreamAccepted = onStreamAccepted
							nori.chatStreamWithMemoryReceipt(requestId, baseUrl, apiKey, model, payload, thinkingMode, memoryToken)
						} else if (nori.chatStreamWithMemory) {
							nori.chatStreamWithMemory(baseUrl, apiKey, model, payload, thinkingMode, memoryToken)
						} else throw new Error("记忆发送校验不可用")
					} else {
						nori.chatStream(baseUrl, apiKey, model, payload, resolveThinking(baseUrl, thinking))
						safeCallback(() => options?.onDispatched?.(ready))
					}
				} catch (e) {
					if (settled) return
					cleanup()
					const msg = `发起流式请求失败: ${String(e)}`
					finish({ok: false, content: "", cancelled: false, message: msg})
					safeCallback(() => callbacks.onError(msg))
				}
				return
			}
			// 回退: 非流式
			void sendChat(baseUrl, apiKey, model, messages, thinking, {...options, signal}).then((r) => {
				if (r.ok) {
					const content = r.content ?? ""
					finish({ok: true, content, cancelled: false})
					safeCallback(() => callbacks.onDelta(content))
					safeCallback(() => callbacks.onDone(content))
				} else {
					const message = r.message ?? "请求失败"
					finish({ok: false, content: "", cancelled: message === "已停止", message})
					safeCallback(() => callbacks.onError(message))
				}
			}).catch((e) => {
				// 非流式分支自身异常也必须有终态, 否则队列永久卡住
				const message = e instanceof Error ? e.message : String(e)
				finish({ok: false, content: "", cancelled: false, message})
				safeCallback(() => callbacks.onError(message))
			})
		})
	}
	// 队列只关心"这一路是否已收尾", 不把失败当异常向上抛 (失败已经通过终态表达)
	const mine: Promise<StreamChatOutcome> = streamQueue.then(task, task)
	streamQueue = mine   // 串行链只用来排队; 每个调用方拿到的是自己这一路的终态
	return mine
}

/** 打断当前流式聊天 */
export const cancelChatStream = (): void => {
	try {
		window.NoriChat?.chatStop?.()
	} catch {
		// 忽略
	}
}

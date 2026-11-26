export interface Topic { title: string; summary: string; source: string; category: string; published: string; url: string }
export const evergreenTopics: Topic[] = [
	["游戏里的雨为什么听起来不一样？", "从屋檐、脚步和远雷，听一段游戏里的天气。", "游戏与虚拟世界"],
	["末班车里的城市声景", "关门提示、车轮与报站声，组成一段回家的路。", "城市与旅行"],
	["一首歌的前奏，怎样让你认出它？", "从节奏和音色，聊聊记住旋律之前的几秒钟。", "音乐与声音"],
].map(([title, summary, category]) => ({title, summary, category, source: "常青选题", published: "", url: ""}))
const clean = (value: unknown, size: number) => typeof value === "string" ? value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, size) : ""
export function validTopic(item: unknown): item is Topic {
	if (!item || typeof item !== "object") return false
	const entry = item as Topic
	if (![entry.title,entry.summary,entry.source,entry.category,entry.published,entry.url].every(value => typeof value === "string") || !entry.title || !Number.isFinite(Date.parse(entry.published))) return false
	try { const url = new URL(entry.url); return url.protocol === "https:" && ["podcasts.apple.com","itunes.apple.com","github.com"].includes(url.hostname) } catch { return false }
}
const request = async (url: string, signal: AbortSignal) => {
	const response = await fetch(url, {signal, credentials: "omit", referrerPolicy: "no-referrer"})
	if (!response.ok) throw Error("来源暂不可用")
	return response.json()
}
export async function podcasts(term: string, category: string, signal: AbortSignal): Promise<Topic[]> {
	const params = new URLSearchParams({term, country:"cn", entity:"podcastEpisode", limit:"12"})
	const data = await request("https://itunes.apple.com/search?" + params, signal)
	return data.results.map((row: Record<string, unknown>) => ({title: clean(row.trackName,180), summary: clean(row.description || row.shortDescription,420), source: clean(row.collectionName,80), category, published: row.releaseDate, url: row.trackViewUrl})).filter(validTopic)
}
export async function releases(signal: AbortSignal): Promise<Topic[]> {
	const rows = await request("https://api.github.com/repos/godotengine/godot/releases?per_page=6", signal)
	return rows.filter((row: Record<string, unknown>) => !row.draft && !row.prerelease).map((row: Record<string, unknown>) => ({title: "Godot · " + clean(row.name || row.tag_name,120), summary: clean(row.body,420), source:"Godot 官方公告", category:"游戏与虚拟世界", published:row.published_at, url:row.html_url})).filter(validTopic)
}
export function mergeTopics(items: Topic[]) {
	const unique = new Map<string,Topic>()
	for (const item of items) if (validTopic(item)) unique.set(item.url, item)
	return [...unique.values()].sort((left,right) => Date.parse(right.published) - Date.parse(left.published)).slice(0,60)
}

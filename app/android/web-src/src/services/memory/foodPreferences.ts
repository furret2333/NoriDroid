import type {MemoryItem} from "./core"
import {factualClauses, type EvidenceMessage} from "./evidence"

// Keep the actual object. A shared ingredient alone does not make two dishes equivalent.
const dessert = /(?:蛋糕|千层|提拉米苏|布丁|冰淇淋|冰激凌|雪糕|双皮奶|奶冻|甜甜圈|泡芙|慕斯|曲奇|马卡龙|蛋挞|甜品|甜点|糖水|饼干|巧克力|芝士派|大福|麻薯)$/
const dish = /(?:菜|面条|米饭|炒饭|火锅|烧烤|饺子|馄饨|包子|披萨|汉堡|寿司|米粉|拉面|青椒|辣椒|番茄|西红柿|黄瓜|胡萝卜|土豆|洋葱|西兰花|茄子|豆腐|葱|姜|蒜|蘑菇|牛肉|羊肉|猪肉|鸡肉|鱼肉|虾仁|鸡蛋)$/
const drink = /(?:咖啡|奶茶|果茶|红茶|绿茶|乌龙茶|牛奶|果汁|可乐|汽水|饮料|豆浆|拿铁|美式咖啡)$/
const category = (value: string) => dessert.test(value) ? "dessert" : drink.test(value) ? "drink" : dish.test(value) ? "dish" : undefined

export const foodPreference = (text: string) => {
	const match = /^(?:我|用户|主人)?(?:现在|目前|已经|一直|平时)?(?:特别|很|真)?(最喜欢|最爱|喜欢|偏爱|爱|不再喜欢|不喜欢|不爱|讨厌|反感)(吃|喝)?(?:的(?:甜品|甜点|菜|饮料|食物)是)?([\p{L}\p{N}]{1,24}?)(?:了)?[呀啊哦。！!]*$/u.exec(text.trim())
	if (!match) return
	const [, verb, action, object] = match
	if (/什么|哪些|是不是|如果|或者|还是|和|以及|但是|喜欢|讨厌|不爱|以外|除了|的时候|做的|吗$|呢$/.test(object)) return
	const kind = category(object)
	if (!kind && !action) return
	return {kind: kind ?? (action === "喝" ? "drink" : "food"), value: object.replace(/千层蛋糕$/, "千层"),
		negative: /^(?:不|讨厌|反感)/.test(verb), favorite: verb.startsWith("最")}
}

// Match only first-person category questions. A named dish or another person's tastes use normal retrieval.
export const foodQuestion = (query: string) => {
	const text = query.trim().replace(/^(?:请问|你还记得|你记得|你知道|还记得)/, "").replace(/[呀啊呢吗？?。！!\s]+$/, "")
	const noun = /^(?:甜品|甜点|甜食|点心|菜品|菜|饮料|饮品|食物|美食|东西)$/
	const forward = /^(?:我|用户|主人)(?:现在|平时)?(最喜欢|最爱|喜欢|爱|不喜欢|不爱|讨厌)(吃|喝)?(?:什么|啥|哪些|哪种)(.*)$/.exec(text)
	const reverse = /^(?:有|还有)(?:什么|哪些|啥)(.+?)是我(最喜欢|最爱|喜欢|爱|不喜欢|不爱|讨厌)(吃|喝)?的$/.exec(text)
	const verb = forward?.[1] ?? reverse?.[2]
	const action = forward?.[2] ?? reverse?.[3]
	const field = forward?.[3] ?? reverse?.[1] ?? ""
	if (!verb || !(field ? noun.test(field) : action) || (field === "东西" && !action)) return
	const kind = /甜|点心/.test(field) ? "dessert" : /菜/.test(field) ? "dish" : /饮/.test(field) || action === "喝" ? "drink" : "food"
	return {kind, negative: /^(?:不|讨厌)/.test(verb), favorite: verb.startsWith("最")}
}

export const foodCandidates = (query: NonNullable<ReturnType<typeof foodQuestion>>, pool: MemoryItem[]) => {
	const unique = new Map<string, {item: MemoryItem; favorite: boolean}>()
	for (const item of pool) {
		const food = foodPreference(item.content)
		if (!food || food.negative !== query.negative || (query.favorite && !food.favorite)) continue
		if (query.kind === "food" ? food.kind === "drink" : query.kind !== food.kind) continue
		const previous = unique.get(food.value)
		if (!previous || (food.favorite && !previous.favorite) ||
			(food.favorite === previous.favorite && item.importance > previous.item.importance)) {
			unique.set(food.value, {item, favorite: food.favorite})
		}
	}
	return [...unique.values()].map(row => row.item)
		.sort((a, b) => (b.sourceTs ?? b.createdAt) - (a.sourceTs ?? a.createdAt))
}

// The old rule sometimes stored only the second half as an ordinary like. Require the
// original paired statement and an existing replacement. Never re-extract deleted facts.
export const legacyFoodReplacements = (items: MemoryItem[], history: () => readonly EvidenceMessage[]) => {
	const replaced = new Map<string, string>()
	const favorites = new Map<string, string>()
	const foods = items.flatMap(item => {
		if (item.sourceKind !== "rule" || item.sourceMessages?.length || !item.sourceTs) return []
		const food = foodPreference(item.content)
		return food && !food.negative ? [{item, food, at: item.sourceTs}] : []
	})
	if (new Set(foods.map(row => row.food.value)).size < 2) return {replaced, favorites}
	for (const message of history()) {
		if (message.role !== "user" || (message.origin && message.origin !== "input") || !message.ts || message.revision) continue
		const match = /^(我(?:现在|目前|已经)?(?:不再喜欢|不喜欢|不爱).+?了)[，,]\s*((?:我)?(?:现在)?(?:最喜欢|最爱)(?:吃|喝).+?)。?$/.exec(message.content.trim())
		if (!match || factualClauses(message.content).length !== 2) continue
		const before = foodPreference(match[1]), after = foodPreference(match[2])
		if (!before || !after || before.value === after.value) continue
		const at = message.ts
		const candidates = foods.filter(row => row.food.value === after.value && row.at >= at && row.at - at < 60000)
		if (candidates.length !== 1) continue
		const next = candidates[0]
		const prior = foods.filter(row => row.food.value === before.value && row.at < at)
		if (!prior.length) continue
		for (const row of prior) replaced.set(row.item.id, next.item.id)
		// Restore only the literal clause that produced the legacy normalized rule.
		const original = match[2].replace(/^(?:我)?(?:现在)?/, "")
		if (next.item.type === "preference" && next.item.content === original.replace(/^最(?:喜欢|爱)/, "喜欢")) {
			favorites.set(next.item.id, original)
		}
	}
	return {replaced, favorites}
}

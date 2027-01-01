import {setTimeout as delay} from "node:timers/promises"
import {DeviceFailure, requireCondition} from "./android-device.mjs"

const normalize = value => (value || "").replaceAll("&#10;", " ").replace(/\s+/g, " ").trim()
export function nodesOf(xml) {
	const nodes = []
	for (const match of xml.matchAll(/<node\s+([^>]+)>/g)) {
		const fields = Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]))
		if (fields.package !== "com.noridroid" || fields["visible-to-user"] === "false") continue
		const rect = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(fields.bounds)
		if (!rect || +rect[3] <= +rect[1] || +rect[4] <= +rect[2]) continue
		const labels = [fields.text, fields["content-desc"]].map(normalize).filter(Boolean)
		nodes.push({
			labels, clickable: fields.clickable === "true" && fields.enabled === "true",
			x: Math.floor((+rect[1] + +rect[3]) / 2), y: Math.floor((+rect[2] + +rect[4]) / 2),
			secret: fields.password === "true" && normalize(fields.text).length > 0,
		})
	}
	return nodes
}
const matches = (node, label) => node.labels.some(value =>
	typeof label === "string" ? value === label : label.test(value))
const settled = /^来源状态\s*·\s*\d+\s*(个栏目|项未更新)$/
const contains = (nodes, labels) => labels.every(label => nodes.some(node => matches(node, label)))
function button(nodes, label) {
	const found = nodes.filter(node => node.clickable && matches(node, label))
	requireCondition(found.length <= 1, "ambiguous-control")
	return found[0]
}

export function androidJourney(device, signal, save) {
	async function readTree() {
		const nodes = nodesOf(await device.dump())
		if (nodes.some(node => node.secret)) throw new DeviceFailure("unexpected-private-input")
		return nodes
	}
	async function until(pick, timeout = 25000) {
		const deadline = Date.now() + timeout
		do {
			const result = pick(await readTree())
			if (result) return result
			await delay(500, undefined, {signal})
		} while (Date.now() < deadline)
		throw new DeviceFailure("expected-app-controls-unavailable")
	}
	async function press(candidate) {
		await device.tap(candidate.x, candidate.y)
		await delay(320, undefined, {signal})
	}
	async function tap(label, ...labels) {
		await press(await until(nodes => contains(nodes, labels) && button(nodes, label)))
	}
	async function menu(label) {
		const toggle = "展开功能菜单"
		const open = await until(nodes => button(nodes, label) ?? button(nodes, toggle))
		await press(open)
		if (matches(open, toggle)) await tap(label)
	}
	// One fresh tree per observation. The post-capture tree also identifies the
	// next button, and no coordinates survive an intervening UI interaction.
	async function captureAndClose(name, close, label) {
		const image = await device.capture()
		const nodes = await readTree()
		const target = contains(nodes, [label]) && button(nodes, close)
		requireCondition(target, "screen-changed-during-capture")
		save(name, image)
		await press(target)
	}
	async function center(name, label, content) {
		await tap(label)
		await until(nodes => contains(nodes, ["‹ 收起", content]))
		await captureAndClose(name, "‹ 收起", content)
		await until(nodes => nodes.some(node => matches(node, label)) && !nodes.some(node => matches(node, "‹ 收起")))
	}
	return {
		async intro() {
			await tap("稍后再说", "配置文字聊天")
			await until(nodes => nodes.some(n => matches(n, "展开功能菜单") || matches(n, "电台")))
		},
		async radio() {
			await menu("电台")
			await tap("逛逛", "关闭电台")
			const nodes = await until(all => contains(all, ["关闭电台", settled]) &&
				!all.some(n => matches(n, "更新中")) && all, 75000)
			const label = nodes.flatMap(n => n.labels).find(value => settled.test(value))
			const summary = /(\d+)\s*(个栏目|项未更新)/.exec(label)
			requireCondition(summary && Number(summary[1]) > 0 &&
				(summary[2] === "项未更新" || Number(summary[1]) === 5), "missing-source-state")
			await captureAndClose("radio", "关闭电台", label)
			return summary[2] === "项未更新" ? {unavailable: Number(summary[1])} : {reportedChannels: Number(summary[1])}
		},
		async settings() {
			await menu("设置")
			await until(nodes => contains(nodes, ["基础设置", "我的数据", "API 用量", "资源"]))
		},
		data: () => center("data", "我的数据", "重新盘点"),
		usage: () => center("usage", "API 用量", "用量"),
		resources: () => center("resources", "资源", "检查本机"),
	}
}

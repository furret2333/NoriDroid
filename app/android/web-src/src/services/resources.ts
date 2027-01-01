export interface ResourceItem {
	id: string
	kind: "model" | "bgm" | "scene" | "sfx" | "voice" | "persona"
	license: string
	version: string
	minVersionCode: number
	status: "available" | "withdrawn" | "import"
	bytes: number
	sha256: string
	dependencies: string[]
	notes: string
}

interface Installed {
	id: string
	kind: ResourceItem["kind"]
	version: string
	previous: string
	sha256: string
}
export interface ResourceSnapshot {
	client: number
	origins: string[]
	items: ResourceItem[]
	installed: Installed[]
	updated: number
	voice: boolean
}

type Action = "cacheVoice" | "status" | "refresh" | "install" | "rollback"
interface NativeResources {
	request(token: string, action: Action, id: string, mirror: number, expectedDigest: string): boolean
	cancel(token: string): void
	sceneVersion(): string
}
declare global {
	interface Window {
		NoriResources?: NativeResources
		__noriResourceResult?: (json: string) => void
	}
}

export function studyScene() {
	try {
		const version = window.NoriResources?.sceneVersion()
		if (version && /^[a-f0-9]{64}$/.test(version)) return "/scene-local/study.webp?v=" + version
	} catch { /* 未安装场景包时使用随包图。 */ }
}

export function canInstall(catalog: ResourceSnapshot, item: ResourceItem): string {
	if (item.status === "withdrawn") return "此版本已撤回"
	if (item.status === "import") return "仅限授权导入"
	if (item.minVersionCode > catalog.client) return "需要更高版本的应用"
	for (const id of item.dependencies) {
		const target = catalog.items.find(entry => entry.id === id && entry.status === "available")
		if (!target || !catalog.installed.some(local => local.id === id && local.kind === target.kind && local.sha256 === target.sha256)) return "请先安装 " + id
	}
	return ""
}

let serial = 0
export function resourceAction(action: Action, signal: AbortSignal, item?: ResourceItem, mirror = 0) {
	return new Promise<ResourceSnapshot>((resolve, reject) => {
		const bridge = window.NoriResources
		if (!bridge) return reject(Error("此功能需要安装提供资源管理的 Android 版本。"))
		if (window.__noriResourceResult) return reject(Error("上一项资源操作仍在进行，请稍后重试。"))
		const token = "res-" + Date.now() + "-" + ++serial
		const finish = (data?: ResourceSnapshot, message?: string) => {
			if (window.__noriResourceResult !== receive) return
			delete window.__noriResourceResult
			clearTimeout(timeout)
			signal.removeEventListener("abort", cancel)
			if (data) resolve(data)
			else reject(Error(message || "无法读取资源信息，请重试。"))
		}
		function receive(raw: string) {
			try {
				const result = JSON.parse(raw)
				if (result.token === token) finish(result.ok ? result.snapshot : undefined, result.error)
			} catch { finish() }
		}
		function cancel() {
			try { bridge?.cancel(token) } catch { /* 保留原生任务自身的超时。 */ }
		}
		window.__noriResourceResult = receive
		const timeout = setTimeout(() => { cancel(); finish(undefined, "操作超时，请重新检查本机版本。") }, 300000)
		signal.addEventListener("abort", cancel, {once: true})
		try {
			if (signal.aborted || !bridge.request(token, action, item?.id ?? "", mirror, item?.sha256 ?? "")) {
				finish(undefined, "资源组件忙，请稍后重试。")
			}
		} catch { finish() }
	})
}

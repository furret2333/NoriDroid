import {onBeforeUnmount, reactive, type InjectionKey} from "vue"
import {canInstall, resourceAction, type ResourceSnapshot} from "../services/resources"
import {ensureModel, listInstalled} from "../services/live2d/modelStore"
import {fetchLive2dList} from "../services/gateway/api"
import {loadCustomPersona} from "../services/chat"
import {refreshBgmReady} from "../services/bgm"
import {readSfxStatus} from "../services/sfx"

type Actions = {
	downloadMissingAudio: (kind: "bgm" | "sfx") => Promise<void>
	downloadMissingPersona: () => Promise<void>
	refresh: (kind: string) => void
}
export const downloadsKey: InjectionKey<ReturnType<typeof useResourceDownloads>> = Symbol("resourceDownloads")

/** 任务由主窗口持有，收起设置不会丢失进度。单个传统下载器结束后再检查停止标志。 */
export function useResourceDownloads(actions: Actions) {
	let current: AbortController | undefined
	const state = reactive({busy: false, stopping: false, notice: "", revision: 0})
	function stop() {
		if (!current) return
		state.stopping = true
		current.abort()
	}
	onBeforeUnmount(stop)

	async function start(mirror = 0) {
		if (state.busy) return
		if (window.__noriResourceResult) {
			state.notice = "上一项资源操作尚未结束，请稍后再试。"
			return
		}
		state.busy = true
		current = new AbortController()
		const {signal} = current
		let done = 0
		const failed: string[] = []
		const changed = new Set<string>()
		async function attempt(name: string, run: () => Promise<void>, kind?: string) {
			if (signal.aborted) return
			state.notice = "正在下载 " + name + " · 已完成 " + done + " 项"
			try {
				await run()
				done++
				if (kind) changed.add(kind)
			} catch {
				if (!signal.aborted) failed.push(name)
			}
		}

		try {
			state.notice = "正在检查本机资源…"
			let catalog: ResourceSnapshot = await resourceAction("status", signal)
			if (catalog.origins.length && !signal.aborted) {
				try { catalog = await resourceAction("refresh", signal) }
				catch { if (!signal.aborted) failed.push("更新目录") }
			}
			// 以目录声明为准，不能借旧下载地址绕过撤回、版本或授权限制。
			const listed = (kind: string, id = kind) => catalog.items.some(i => i.kind === kind && i.id === id)
			const pending = catalog.items.filter(i => i.status === "available" && i.minVersionCode <= catalog.client &&
				!catalog.installed.some(local => local.kind === i.kind && local.id === i.id))
			while (pending.length && !signal.aborted) {
				const index = pending.findIndex(item => !canInstall(catalog, item))
				if (index < 0) {
					failed.push(...pending.map(item => item.id + "（缺少依赖）"))
					break
				}
				const [item] = pending.splice(index, 1)
				await attempt(item.id, async () => {
					catalog = await resourceAction("install", signal, item, mirror)
				}, item.kind)
			}
			const installed = await listInstalled()
			for (const model of (await fetchLive2dList()).list) {
				if (listed("model", model.id) || installed.some(i => i.id === model.id)) continue
				await attempt(model.name, async () => { await ensureModel(model.id, model.name) }, "model")
			}
			if (!listed("bgm") && !refreshBgmReady()) await attempt("背景音乐", () => actions.downloadMissingAudio("bgm"))
			if (!listed("sfx") && !readSfxStatus().ready) await attempt("音效", () => actions.downloadMissingAudio("sfx"))
			if (!catalog.voice) await attempt("预设参考音频", async () => {
				if (!(await resourceAction("cacheVoice", signal)).voice) throw Error("缓存失败")
			})
			if (!loadCustomPersona()) await attempt("官方人设", actions.downloadMissingPersona)
			state.notice = signal.aborted ? "已停止，已下载的资源会保留。" :
				failed.length ? "已完成 " + done + " 项，未完成：" + failed.join("、") + "。可再次点击补齐。" :
				done ? "下载完成，已补齐 " + done + " 项资源。" : "可下载的资源已齐全。"
		} catch (error) {
			state.notice = signal.aborted ? "已停止下载。" : error instanceof Error ? error.message : "检查失败，请重试。"
		} finally {
			current = undefined
			state.busy = state.stopping = false
			state.revision++
			for (const kind of changed) actions.refresh(kind)
		}
	}
	return {state, start, stop}
}

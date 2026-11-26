import {compareAndWriteFile, readFileState, writeFile, type FileReadState} from "../chat"

type MemoryBridge = {
	readMemoryStore?: () => string
	commitMemoryStore?: (expected: string, content: string) => string
	memoryDispatchToken?: () => string
	memoryProfileDispatchToken?: () => string
}
const native = (): MemoryBridge | undefined => (window as unknown as {NoriChat?: MemoryBridge}).NoriChat

export const readMemoryDispatchToken = (): string | undefined => {
	const bridge = native()
	if (!bridge?.memoryDispatchToken) return undefined
	const token = bridge.memoryDispatchToken()
	if (!token) throw new Error("记忆暂时读不到，已暂停发送")
	return token
}

export const readMemoryProfileDispatchToken = (): string | undefined => native()?.memoryProfileDispatchToken?.() || undefined

const readErrorMessage = (reason?: string): string => {
	if (reason === "err:schema") return "记忆来自不支持的版本，已暂停保存"
	if (reason === "err:corrupt") return "记忆文件损坏，已保留原文件并暂停保存"
	if (reason === "err:diverged") return "记忆副本存在冲突，已保留原文件并暂停保存"
	return "旧记忆暂时读不到，已暂停保存；请检查公共目录权限"
}

/** Native publication owns both public replicas; older bridges retain the existing CAS path. */
export const readMemoryFileState = (name: string): FileReadState => {
	try {
		const bridge = native()
		const state: FileReadState = name === "memory.json" && bridge?.readMemoryStore
			? JSON.parse(bridge.readMemoryStore()) : readFileState(name)
		if (state?.status === "error") return {status: "error", message: readErrorMessage(state.message)}
		if (!["ok", "missing"].includes(state?.status) || typeof state.content !== "string") {
			return {status: "error", message: "记忆读取结果无效"}
		}
		if (state.content) {
			let value: {schemaVersion?: unknown} | undefined
			try { value = JSON.parse(state.content) } catch { /* Existing corrupt-file recovery handles malformed JSON. */ }
			if (value && value.schemaVersion !== undefined && ![1, 2].includes(value.schemaVersion as number)) {
				return {status: "error", message: "记忆来自不支持的版本，已暂停保存"}
			}
		}
		return state
	} catch { return {status: "error", message: "记忆读取失败，已暂停保存"} }
}

export const commitMemorySnapshot = (expected: string, content: string): "ok" | "conflict" | "error" => {
	try {
		const bridge = native()
		if (!bridge?.commitMemoryStore) return compareAndWriteFile("memory.json", expected, content)
		const result = bridge.commitMemoryStore(expected, content)
		return result === "ok" || result === "conflict" ? result : "error"
	} catch { return "error" }
}

/** A managed commit has already published a durable replica; WebViews cannot overwrite its backup. */
export const saveMemoryReplica = (content: string): boolean =>
	native()?.commitMemoryStore ? true : writeFile("memory.json.bak", content)

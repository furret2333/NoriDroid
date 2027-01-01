import {currentMemoryGeneration, listAll, type MemoryRecall} from "./index"
import {decisionVersion} from "./decisions"
import {textFingerprint} from "./evidence"

/** 只在当前主界面保留最近的回执。版本原文含有记忆正文，不能随回执留存。 */
export const createReplyRecall = () => {
	const receipts = new Map<string, {generation: string; versions: Map<string, string>}>()
	const track = (replyId: string, selection: MemoryRecall, ids: readonly string[]) => {
		const versions = new Map<string, string>()
		for (const id of ids) {
			const version = selection.versions.get(id)
			versions.set(id, version ? textFingerprint(version) : "")
		}
		receipts.set(replyId, {generation: selection.generation, versions})
		if (receipts.size > 100) receipts.delete(receipts.keys().next().value!)
	}
	const read = (replyId: string) => {
		const receipt = receipts.get(replyId)
		if (!receipt || currentMemoryGeneration() !== receipt.generation) return null
		const current = new Map(listAll().memories.map(item => [item.id, item]))
		const entries = [...receipt.versions].flatMap(([id, version]) => {
			const item = current.get(id)
			return item && !item.deletedAt && textFingerprint(decisionVersion(item)) === version ? [item] : []
		})
		return {entries, unavailable: receipt.versions.size - entries.length}
	}
	return {track, read}
}

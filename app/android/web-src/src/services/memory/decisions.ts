import {normalizeForCompare, selfFact, type MemoryDecision, type MemoryItem} from "./core"
import {mergeFactSources} from "./evidence"
import {factAssertions, hasQuotation, quotedPreferenceKey} from "./factText"

/** A frozen version of exactly the records shown to this request, never the whole pool. */
export const decisionVersion = (item: MemoryItem): string => JSON.stringify([
	item.content, item.type, item.updatedAt, item.invalidAt, item.fadedAt, item.fadedReason,
	item.deletedAt, item.tags, item.decayDays, item.retentionBeforePin, item.sourceTs,
	item.sourceKind, item.sourceFromTs, item.supersededBy, item.goalOutcome,
])

export const sameDecisionFact = (a: string, b: string): boolean => {
	const titleA = quotedPreferenceKey(a), titleB = quotedPreferenceKey(b)
	if (titleA || titleB) return titleA === titleB
	if (hasQuotation(a) || hasQuotation(b)) return a.trim() === b.trim()
	if (normalizeForCompare(a) === normalizeForCompare(b)) return true
	if (/[，,。；;\n].+/.test(a) || /[，,。；;\n].+/.test(b)) return false
	const x = selfFact(a), y = selfFact(b)
	return !!x && !!y && x.key === y.key && x.value === y.value
}

// Multiple positive interests coexist. A new hobby alone cannot retract an old one.
const positiveInterest = (text: string): boolean => /^(?:我|主人|用户)?(?:现在|目前|一直|最近)?(?:最)?(?:喜欢|喜爱|偏爱|热爱|钟爱|爱好).+/.test(text.trim())

const retainsFact = (text: string, assertions: readonly string[], fact: string): boolean =>
	sameDecisionFact(text, fact) || assertions.some(s => sameDecisionFact(s, fact))

/** Validation is deterministic here; factIds are associations, not semantic evidence. */
export const planMemoryDecisions = (
	decisions: readonly MemoryDecision[], facts: readonly MemoryItem[], current: readonly MemoryItem[],
	versions: ReadonlyMap<string, string>,
): {patches: Map<string, {text: string; sourceTs: number; sourceMessages?: MemoryItem["sourceMessages"]}>; invalidIds: Set<string>; absorbed: Set<number>} => {
	const patches = new Map<string, {text: string; sourceTs: number; sourceMessages?: MemoryItem["sourceMessages"]}>()
	const invalidIds = new Set<string>(), absorbed = new Set<number>()
	const byId = new Map(current.filter(m => !m.invalidAt && !m.fadedAt &&
		versions.get(m.id) === decisionVersion(m)).map(m => [m.id, m]))
	const factIndex = new Map<string, number>()
	const duplicates = new Set<string>()
	facts.forEach((f, i) => { if (factIndex.has(f.id)) duplicates.add(f.id); factIndex.set(f.id, i) })
	// Conflicting outputs for one candidate cannot depend on model output order.
	const counts = new Map<string, number>()
	for (const d of decisions) counts.set(d.id, (counts.get(d.id) ?? 0) + 1)
	for (const d of decisions) {
		const old = byId.get(d.id)
		if (!old || counts.get(d.id) !== 1 || d.event === "ADD") continue
		let linked: number[]
		if (d.factIds !== undefined) {
			if (!d.factIds.length || d.factIds.some(id => !factIndex.has(id) || duplicates.has(id))) continue
			linked = d.factIds.map(id => factIndex.get(id)!)
		} else {
			// Older providers may omit links. Only identical facts are safe to absorb then.
			linked = facts.flatMap((f, i) => sameDecisionFact(d.event === "UPDATE" ? d.text : old.content, f.content) ? [i] : [])
			if (d.event === "DELETE") continue
		}
		if (!linked.length) continue
		if (d.event === "DELETE") {
			// Explicit same-object reversals are handled by the deterministic write path.
			if (!quotedPreferenceKey(old.content) && !positiveInterest(old.content)) invalidIds.add(d.id)
			continue
		}
		if (d.event === "NONE") {
			const retained = factAssertions(old.content)
			for (const i of linked) {
				if (retainsFact(old.content, retained, facts[i].content)) absorbed.add(i)
			}
			continue
		}
		if (!d.text) continue
		// Each assertion in an UPDATE must already be present in a linked input fact or
		// the old record. An unrelated identity cannot ride along in a valid rewrite.
		const assertions = factAssertions(d.text)
		const oldAssertions = factAssertions(old.content)
		if (assertions.length > 1 && assertions.some(quotedPreferenceKey)) continue
		if (!assertions.length || !assertions.every(s => retainsFact(old.content, oldAssertions, s) ||
			linked.some(i => sameDecisionFact(s, facts[i].content)))) continue
		const before = selfFact(old.content), after = selfFact(d.text)
		if (before && after && (before.key !== after.key || before.value !== after.value)) continue
		const used = linked.filter(i => retainsFact(d.text, assertions, facts[i].content))
		const willPatch = d.text !== old.content && d.text.length >= old.content.length && used.length > 0
		if (willPatch) {
			const retained = used.map(i => facts[i])
			if (oldAssertions.every(s => retainsFact(d.text, assertions, s))) retained.push(old)
			patches.set(d.id, {text: d.text,
				sourceTs: Math.max(...retained.map(fact => fact.sourceTs ?? fact.createdAt)),
				sourceMessages: mergeFactSources(retained.flatMap(fact => fact.sourceMessages ?? []))})
		}
		// Only assertions retained in the store can consume input facts. A rejected
		// shorter rewrite or unchanged old text must not silently drop new evidence.
		for (const i of willPatch ? used : linked.filter(i => retainsFact(old.content, oldAssertions, facts[i].content))) absorbed.add(i)
	}
	return {patches, invalidIds, absorbed}
}

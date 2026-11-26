import assert from "node:assert/strict"
import {mkdtempSync, readFileSync, readdirSync} from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {setImmediate} from "node:timers/promises"

const root = path.resolve(import.meta.dirname, "..")
const output = mkdtempSync(path.join(root, "tmp-memcheck/_v363-"))
const pkg = readdirSync(path.join(root, "node_modules/.pnpm")).find(x => x.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(root, "node_modules/.pnpm", pkg, "node_modules/esbuild/lib/main.js")))
await build({stdin: {contents: 'export * from "./src/services/memory/index"; export * from "./src/services/memory/context"; export * from "./src/services/memory/core"; export * from "./src/services/memory/evidence"; export * from "./src/services/memory/lifecycle"; export * from "./src/services/memory/profile"; export * from "./src/services/chat";', resolveDir: root},
  outfile: path.join(output, "test.mjs"), bundle: true, platform: "neutral", format: "esm", plugins: [{name: "raw", setup(b) {
    b.onResolve({filter: /\?raw$/}, a => ({path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: "raw"}))
    b.onLoad({filter: /./, namespace: "raw"}, a => ({loader: "text", contents: readFileSync(a.path, "utf8")}))
  }}]})
const files = new Map()
const bridge = {readFile: n => files.get(n) ?? "", writeFile: (n, s) => {files.set(n, s); return "ok"},
  writeFileIfUnchanged(n, old, s) {return (files.get(n) ?? "") === old ? this.writeFile(n, s) : "conflict"}}
globalThis.window = {NoriChat: bridge}
const item = (id, content, extra = {}) => ({id, content, type: "preference", importance: .8, confidence: .9,
  createdAt: Date.now(), updatedAt: Date.now(), lastAccessedAt: 0, accessCount: 0, tags: [], decayDays: null, ...extra})
const seed = (memories = [], extra = {}) => files.set("memory.json", JSON.stringify({schemaVersion: 2, memories,
  summaries: [], blocks: [], deletedBin: [], tombstones: [], summarizedMsgCount: 0, trimmedMsgCount: 0, ...extra}))
let passed = 0, failed = 0, seq = 0
async function test(name, fn) {
  files.clear(); seed(); globalThis.window = {NoriChat: {...bridge}}
  const m = await import(`${pathToFileURL(path.join(output, "test.mjs"))}?${seq++}`)
  try {await fn(m); passed++; console.log(`PASS ${name}`)}
  catch (e) {failed++; console.error(`FAIL ${name}: ${e.stack}`)}
  finally {await m.flushMemoryPersist(); m.__resetMemorySessionForTest(); m.flushChatPersist()}
}

await test("profile shows only active preferences supported by a direct statement or manual correction", async m => {
  const user = (id, content, extra = {}) => ({id, content, role: "user", ts: 20, ...extra})
  const from = (id, content, extra = {}) => item(id, content, {sourceKind: "rule", sourceMessages: [{id, ts: 20}], ...extra})
  const direct = user("direct", "我喜欢下雨天。")
  const negative = user("negative", "我不喜欢咖啡")
  const messages = [direct, negative, user("other", "我朋友喜欢下雨天"), user("quoted", "朋友说：‘我喜欢下雨天’"),
    user("past", "我以前喜欢下雨天"), user("temporary", "我今天喜欢下雨天"), user("guess", "我可能喜欢下雨天"),
    user("question", "我喜欢下雨天吗？"), user("touch", direct.content, {origin: "touch"}),
    user("assistant", direct.content, {role: "assistant"}), user("stronger", "我喜欢下雨天"),
    user("reversed", "我不喜欢下雨天"), user("mismatched-time", direct.content, {ts: 21})]
  const sameEvidence = {sourceMessages: [{id: direct.id, ts: direct.ts}]}
  const records = [from("direct", "喜欢下雨天"), from("negative", "不喜欢咖啡", {sourceKind: "llm"}),
    item("manual", "我喜欢简洁的说明", {sourceKind: "manual"}), item("manual-other", "朋友喜欢下雨天", {sourceKind: "manual"}),
    ...["other", "quoted", "past", "temporary", "guess", "question", "touch", "assistant", "reversed", "mismatched-time", "missing"].map(id => from(id, "喜欢下雨天")),
    from("stronger", "最喜欢下雨天"), from("invalid", "喜欢下雨天", {...sameEvidence, invalidAt: 30}),
    from("faded", "喜欢下雨天", {...sameEvidence, fadedAt: 30}), from("deleted", "喜欢下雨天", {...sameEvidence, deletedAt: 30}),
    from("goal", "喜欢下雨天", {...sameEvidence, tags: ["goal"]}), item("legacy", "喜欢下雨天", sameEvidence)]
  const entries = m.deriveProfile(records, messages)
  assert.deepEqual(entries.map(entry => entry.memory.id), ["direct", "negative", "manual"])
  assert.equal(entries[0].source, direct)
  assert.equal(entries[1].source, negative)
  assert.equal(entries[2].source, null)
  assert.deepEqual(m.deriveProfile(records, []).map(entry => entry.memory.id), ["manual"])
})

await test("profile shows verified address, background, active goals and shared experiences with their scope", async m => {
  const named = item("name", "我叫青叶", {type: "core", sourceKind: "rule", sourceMessages: [{id: "source-name", ts: 20}]})
  const records = [named, item("home", "我住在杭州", {type: "fact", sourceKind: "manual"}),
    item("goal", "复习日语", {type: "project", tags: ["goal"]}),
    item("done", "做完网页", {type: "project", tags: ["goal"], goalOutcome: "completed", invalidAt: 20}),
    item("event", "上次我们一起解决了时区问题", {type: "event", sourceKind: "manual"}),
    item("guess", "我叫小雨", {type: "core", sourceKind: "llm"}),
    item("third-party", "我朋友叫青叶", {type: "core", sourceKind: "manual"})]
  const source = {id: "source-name", content: "我叫青叶。", role: "user", ts: 20}
  assert.deepEqual(m.deriveProfile(records.filter(r => r.id !== "guess"), [source]).map(e => [e.memory.id, e.scope]),
    [["name", "address"], ["home", "background"], ["goal", "goal"], ["event", "experience"]])
  assert.ok(!m.deriveProfile(records, [source]).some(e => e.scope === "address"))
  assert.ok(!m.deriveProfile([named], [{...source, content: "我叫什么？"}]).length)
  assert.ok(!m.deriveProfile([named], [{...source, content: "朋友说：‘我叫青叶’"}]).length)
})

await test("chat keeps private background and stored goals out of habitual injection and honors an address change", async m => {
  seed([item("name", "我叫青叶", {type: "core", sourceKind: "manual"}),
    item("home", "我住在杭州", {type: "fact", sourceKind: "manual"}),
    item("goal", "复习日语", {type: "project", tags: ["goal"]}),
    item("event", "上次我们一起解决了时区问题", {type: "event", sourceKind: "manual"}),
    item("style", "我喜欢简洁的说明", {sourceKind: "manual"}),
    item("weather", "我喜欢下雨天", {sourceKind: "manual"})])
  const block = query => m.chatProfileBlock(query, [], [], [])
  assert.match(block("早上好"), /青叶/)
  assert.doesNotMatch(block("早上好"), /杭州|复习日语|时区问题/)
  assert.doesNotMatch(block("以后叫我小雨吧"), /青叶/)
  assert.doesNotMatch(block("我现在叫什么？"), /青叶/)
  assert.equal(block("能用一句话解释吗？"), "")
  assert.equal(block("我喜欢详细的说明"), "")
  assert.match(block("你怎么看我？"), /避免推断性格[\s\S]*喜欢下雨天/)
  assert.doesNotMatch(block("你怎么看我？"), /杭州|复习日语|时区问题/)
})

await test("profile deduplicates against the source of a rendered summary and raw message", async m => {
  const ts = 100
  const content = "我喜欢简洁的说明"
  const source = {id: "style-source", role: "user", content, ts}
  const style = item("style", content, {sourceKind: "rule", sourceMessages: [{id: source.id, ts}]})
  const latest = {role: "user", content: "早上好", ts: 200}
  files.set("chat.json", JSON.stringify([source]))
  globalThis.window.NoriChat.memoryDispatchToken = () => "snapshot"
  globalThis.window.NoriChat.memoryProfileDispatchToken = () => "profile:snapshot"
  const prepared = payload => m.memoryChatOptions(m.selectRecall(latest.content), payload, false, undefined, true).prepareMessages()
  const hasProfile = messages => messages.some(message => message.content.includes("【聊天画像】"))
  const summary = {id: "summary", createdAt: 150, msgCount: 2, content: "用户希望说明精练，并讨论了网站上线安排。",
    evidence: {ids: [source.id], keys: []}}
  seed([style])
  assert.equal(hasProfile(prepared([latest])), true)
  assert.equal(hasProfile(prepared([{...source, content: "这段话已在请求中", parts: [{type: "text", text: content}]}, latest])), false)
  seed([style], {revision: 1, summaries: [summary]})
  const ready = prepared([latest])
  assert.equal(hasProfile(ready), false)
  assert.ok(ready.some(message => message.content.includes("网站上线")))
})

await test("chat profile is scoped, capped, subordinate to the current request and deduplicated", async m => {
  const entries = ["简洁的说明", "简短的回答", "直接的回复", "详细的解释", "委婉的回答", "口语化的说明", "下雨天"]
    .map((style, index) => item(`style${index}`, `我喜欢${style}`, {sourceKind: "manual", sourceTs: 100 - index}))
  seed(entries)
  const block = (query = "聊聊测试", ids = [], texts = []) => m.chatProfileBlock(query, [], ids, texts)
  assert.equal(block().split("\n").length, 5)
  assert.ok(block().length <= 300)
  assert.doesNotMatch(block(), /下雨天/)
  assert.equal(block("帮我修好这个，这次请直接给代码"), "")
  assert.doesNotMatch(block(undefined, ["style0"], ["【历史总结】\n主人喜欢简短的回答。\n主人正在学习西语。"]), /简洁的说明|简短的回答/)
  assert.match(block(undefined, ["style0"], ["朋友喜欢简短的回答。"]), /简短的回答/)
})

await test("queue preparation rechecks profile consent and state, and budget drops profile without reinforcing it", async m => {
  const profile = item("style", "我喜欢简洁的说明", {sourceKind: "manual"})
  seed([profile])
  let enabled = false
  const native = globalThis.window.NoriChat
  native.memoryDispatchToken = () => "snapshot"
  native.memoryProfileDispatchToken = () => enabled ? "profile:snapshot" : ""
  const query = "你好呀"
  const payload = [{role: "system", content: "规则", ts: 0}, {role: "user", content: query, ts: 1}]
  const options = m.memoryChatOptions(m.selectRecall(query), payload, false, undefined, true)
  const hasProfile = messages => messages.some(message => message.content.startsWith("【聊天画像】"))
  assert.equal(hasProfile(options.prepareMessages()), false)
  enabled = true
  const ready = options.prepareMessages()
  assert.equal(hasProfile(ready), true)
  assert.equal(options.memoryDispatchToken(ready), "profile:snapshot")
  options.onDispatched(ready)
  assert.equal(m.listAll().memories[0].accessCount, 0)
  const capped = m.budgetChatMessages(ready, 210, false, options.prioritySystemMessage, options.optionalSystemMessage)
  assert.equal(hasProfile(capped), false)
  assert.equal(options.memoryDispatchToken(capped), "snapshot")
  assert.equal(capped.at(-1).content, query)
  enabled = false
  assert.equal(hasProfile(options.prepareMessages()), false)
  enabled = true
  seed([{...profile, fadedAt: Date.now(), updatedAt: profile.updatedAt + 1}], {revision: 1})
  assert.equal(hasProfile(options.prepareMessages()), false)
})

await test("exact names survive a full lexical lane and a valid empty rerank", async m => {
  seed([item("exact", "我叫青叶", {type: "core", importance: .1}),
    item("same-fact", "我的名字是青叶", {type: "core"}), ...Array.from({length: 10}, (_, index) =>
    item(`noise${index}`, `我的名字是什么，这只是第${index}份练习题`, {type: "core", importance: 1}))])
  const query = "我的名字是什么？"
  const lexical = m.selectRecall(query)
  assert.equal(lexical.ranked.length, 6)
  assert.equal(m.materializeRecall(lexical).ids[0], "exact")
  assert.ok(!m.materializeRecall(lexical).ids.includes("same-fact"))
  const smart = await m.selectRecallSmart(query, async prompt => {
    assert.doesNotMatch(prompt, /青叶/)
    return "[]"
  })
  assert.equal(smart.metrics.outcome, "empty")
  assert.deepEqual(m.materializeRecall(smart).ids, ["exact"])
  assert.deepEqual(m.materializeRecall(await m.selectRecallSmart("今天天气如何？", async () => "[]")).ids, [])
})

await test("a same-ID rewrite by another window invalidates selected evidence", async m => {
  const entry = item("exact", "我叫青叶", {type: "core"})
  seed([entry])
  const selection = m.selectRecall("我叫什么？")
  assert.deepEqual(m.materializeRecall(selection).ids, ["exact"])
  seed([{...entry, content: "我喜欢咖啡", updatedAt: entry.updatedAt + 1}], {revision: 1})
  assert.deepEqual(m.materializeRecall(selection).ids, [])
})

await test("a concurrent same-field conflict prevents dispatch of an unchanged exact record", async m => {
  const query = "我的名字是什么？"
  const entry = item("exact", "我的名字是青叶", {type: "core", sourceTs: 100})
  seed([entry])
  const selection = m.selectRecall(query)
  assert.deepEqual(m.materializeRecall(selection).ids, ["exact"])
  seed([entry, item("conflict", "我的名字是小雨", {type: "core", sourceTs: 100})], {revision: 1})
  const options = m.memoryChatOptions(selection, [{role: "user", content: query}], false)
  const ready = await options.prepareMessages()
  assert.doesNotMatch(ready.map(message => message.content).join(), /青叶|小雨/)
  assert.ok(ready.some(message => message.role === "system" && /确认/.test(message.content)))
  let reranked = false
  const fresh = await m.selectRecallSmart(query, async () => { reranked = true; return '["exact"]' })
  assert.equal(reranked, false)
  assert.deepEqual(m.materializeRecall(fresh).ids, [])
})

await test("explicit history keeps eligible past versions in order without a model choice", async m => {
  const old = (id, name, at, extra = {}) => item(id, `我叫${name}`, {type: "core", sourceTs: at, invalidAt: at + 10, ...extra})
  seed([old("first", "小雪", 100), old("latest", "小雨", 200), old("removed", "小风", 300),
    old("hidden", "小花", 400, {fadedAt: 500}), item("current", "我叫青叶", {type: "core", sourceTs: 500}),
    item("other", "我的朋友叫小林", {type: "core", invalidAt: 10})], {tombstones: [{id: "removed", at: 600}]})
  let reranked = false
  const selection = await m.selectRecallSmart("我以前叫什么？", async () => { reranked = true; return "[]" })
  assert.equal(reranked, false)
  const actual = m.materializeRecall(selection)
  assert.deepEqual(actual.ids, ["latest", "first"])
  assert.equal(actual.text.match(/仅供历史回顾/g)?.length, 2)
})

await test("current, historical and third-party names stay separate", async m => {
  seed([item("current", "我叫青叶", {type: "core"}), item("old", "我叫小雨", {type: "core", invalidAt: 10}),
    item("other", "我的朋友叫小林", {type: "core"})])
  for (const [query, expected, forbidden] of [
    ["我现在叫什么？", "current", ["old", "other"]], ["我以前叫什么？", "old", ["current", "other"]],
    ["我的朋友叫什么？", "other", ["current", "old"]],
  ]) {
    const actual = m.materializeRecall(m.selectRecall(query))
    assert.ok(actual.ids.includes(expected), query)
    assert.ok(forbidden.every(id => !actual.ids.includes(id)), query)
    if (expected === "old") assert.match(actual.text, /仅供历史回顾/)
  }
})

await test("exact evidence outranks auxiliary blocks in the final character budget", async m => {
  seed([item("exact", "我叫青叶", {type: "core"})])
  const query = "我叫什么？"
  const options = m.memoryChatOptions(m.selectRecall(query), [
    {role: "system", content: "规则", ts: 1}, {role: "user", content: query, ts: 2},
  ], false, () => "辅助".repeat(50))
  const actual = m.budgetChatMessages(await options.prepareMessages(), 300, false, options.prioritySystemMessage)
  assert.ok(actual.some(message => message.content.includes("青叶")))
  assert.ok(actual.every(message => !message.content.includes("辅助")))
  assert.equal(actual.at(-1).content, query)
})

await test("streaming drops oversized recall before the only user message when there is no persona", async m => {
  seed([item("exact", "我叫青叶", {type: "core"})])
  const query = "我叫什么？"
  const user = {role: "user", content: query, parts: [{type: "text", text: `${query}${"。".repeat(145)}`}]}
  let request
  globalThis.window.NoriChat.chatStream = (_url, _key, _model, json) => {
    request = JSON.parse(json)
    queueMicrotask(() => globalThis.window.__noriChatDone(JSON.stringify({ok: true, content: "收到"})))
  }
  const options = m.memoryChatOptions(m.selectRecall(query), [user], false)
  const result = await m.sendChatStream("https://test.example", "key", "test", [user],
    {onDelta() {}, onDone() {}, onError() {}}, false, undefined, {...options, inputCharBudget: 300})
  assert.equal(result.ok, true)
  assert.deepEqual(request, [{role: "user", content: user.parts}])
  assert.equal(m.listAll().memories[0].accessCount, 0)
})

await test("dispatch acknowledgment does not reinforce a replacement under the same ID", async m => {
  const entry = item("exact", "我叫青叶", {type: "core"})
  seed([entry])
  const query = "我叫什么？"
  const options = m.memoryChatOptions(m.selectRecall(query), [{role: "user", content: query}], false)
  const ready = await options.prepareMessages()
  assert.ok(ready.some(message => message.content.includes("青叶")))
  seed([{...entry, content: "我叫小雨", updatedAt: entry.updatedAt + 1}], {revision: 1})
  options.onDispatched(ready)
  assert.equal(m.listAll().memories[0].accessCount, 0)
})

await test("a native queue rejection does not count a recall as dispatched", async m => {
  seed([item("exact", "我叫青叶", {type: "core"})])
  const query = "我叫什么？"
  const payload = [{role: "user", content: query, ts: 1}]
  let nativeToken = "before-delete"
  let complete
  globalThis.window.NoriChat.memoryDispatchToken = () => nativeToken
  globalThis.window.NoriChat.chatStream = () => assert.fail("guarded request used legacy bridge")
  globalThis.window.NoriChat.chatStreamWithMemory = (_url, _key, _model, json, _thinking, token) => {
    assert.ok(JSON.parse(json).some(message => message.content.includes("青叶")))
    complete = () => {
      assert.notEqual(token, nativeToken)
      globalThis.window.__noriChatError(JSON.stringify({message: "记忆在等待发送时发生变化，请重试"}))
    }
  }
  const options = m.memoryChatOptions(m.selectRecall(query), payload, false)
  const pending = m.sendChatStream("https://test.example", "key", "test", payload,
    {onDelta() {}, onDone() {}, onError() {}}, false, undefined, options)
  await setImmediate()
  assert.equal(m.listAll().memories[0].accessCount, 0)
  nativeToken = "after-delete"
  complete()
  assert.equal((await pending).ok, false)
  assert.equal(m.listAll().memories[0].accessCount, 0)
  assert.equal(globalThis.window.__noriChatDispatched, undefined)
})

await test("25 ordinary deletions survive merge, reload and restore with combined state", async m => {
  seed(Array.from({length: 25}, (_, i) => item(`m${i}`, `资料编号${i}`, {fadedAt: 10, fadedReason: "manual", invalidAt: 20, tags: ["pinned"]})))
  for (let i = 0; i < 25; i++) assert.equal(m.deleteMemory(`m${i}`), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listDeletedMemories().length, 25)
  const merged = m.mergeStores(JSON.parse(files.get("memory.json")), JSON.parse(files.get("memory.json")))
  assert.equal(merged.deletedBin.length, 25)
  for (let i = 0; i < 25; i++) assert.equal(m.restoreDeletedMemory(`m${i}`), true)
  await m.flushMemoryPersist()
  const restored = JSON.parse(files.get("memory.json")).memories
  assert.equal(restored.length, 25)
  for (const x of restored) {assert.equal(x.fadedAt, 10); assert.equal(x.invalidAt, 20); assert.ok(x.tags.includes("pinned"))}
})
for (const days of [null, 17]) await test(`pin/unpin restores original retention ${days} across restart`, async m => {
  seed([item("p", "我喜欢靛蓝", {decayDays: days})])
  m.pinMemory("p", true); m.pinMemory("p", true)
  await m.flushMemoryPersist(); m.reloadMemory(); m.pinMemory("p", false)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listAll().memories.find(x => x.id === "p").decayDays, days)
})
await test("legacy pinned item does not invent a finite retention policy", async m => {
  seed([item("p", "我喜欢靛蓝", {tags: ["pinned"]})]); m.pinMemory("p", false)
  assert.equal(m.listAll().memories[0].decayDays, null)
})
await test("model cannot invalidate an existing but unoffered ID", async m => {
  seed(Array.from({length: 12}, (_, i) => item(`h${i}`, `我喜欢不同的事物${i}`)))
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async prompt => {
    assert.ok(!prompt.includes("h11")); return JSON.stringify({memory: [{id: "h11", event: "DELETE", factIds: ["f"]}]})
  })
  assert.ok(!m.listAll(true).memories.find(x => x.id === "h11").invalidAt)
})
await test("an offered current candidate accepts a linked invalidation", async m => {
  seed([item("old", "我一直步行通勤")])
  const r = await m.applyLlmMemoryDecision([item("fact", "我现在改坐公交上班")], async prompt => {
    assert.ok(prompt.includes("fact |")); assert.ok(prompt.includes("old |"))
    return JSON.stringify({memory: [{id: "old", event: "DELETE", factIds: ["fact"]}]})
  })
  assert.equal(r.invalidated, 1); assert.ok(m.listAll(true).memories.find(x => x.id === "old").invalidAt)
})
for (const event of ["UPDATE", "NONE"]) await test(`unoffered ${event} cannot absorb a linked fact`, async m => {
  seed(Array.from({length: 12}, (_, i) => item(`h${i}`, `我喜欢不同的事物${i}`)))
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async prompt => {
    assert.ok(!prompt.includes("h11"))
    return JSON.stringify({memory: [{id: "h11", event, text: "我偏爱靛蓝色", factIds: ["f"]}]})
  })
  assert.equal(m.listAll(true).memories.find(x => x.id === "h11").content, "我喜欢不同的事物11")
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
})
await test("a disk edit in another view invalidates the frozen candidate", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () => {
    const data = JSON.parse(files.get("memory.json"))
    data.memories[0] = {...data.memories[0], content: "我喜欢游泳", updatedAt: data.memories[0].updatedAt + 100}
    files.set("memory.json", JSON.stringify(data))
    return JSON.stringify({memory: [{id: "old", event: "DELETE", factIds: ["f"]}]})
  })
  const old = m.listAll(true).memories.find(x => x.id === "old")
  assert.equal(old.content, "我喜欢游泳"); assert.ok(!old.invalidAt)
})
await test("caller changes to fact objects while waiting cannot change the request evidence", async m => {
  seed([item("old", "我喜欢散步")])
  const fact = item("f", "我偏爱靛蓝色")
  await m.applyLlmMemoryDecision([fact], async () => {fact.content = "我是医生"; return "[]"})
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
  assert.ok(m.listAll().memories.every(x => !x.content.includes("医生")))
})
await test("an unknown operation cannot silently become NONE", async m => {
  assert.deepEqual(m.parseLlmMemoryDecision('{"memory":[{"id":"x","event":"TYPO","factIds":["f"]}]}'), [])
})
for (const id of ["invented", "new"]) await test(`model target ${id} cannot mutate an old record`, async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: [{id, event: "DELETE", factIds: ["f"]}]}))
  assert.ok(!m.listAll(true).memories.find(x => x.id === "old").invalidAt)
})
for (const event of ["UPDATE", "NONE", "DELETE"]) await test(`late ${event} cannot act on an edited candidate`, async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我喜欢在公园散步")], async () => {
    m.pinMemory("old", true)
    return JSON.stringify({memory: [{id: "old", event, text: "我喜欢在公园散步", factIds: ["f"]}]})
  })
  const old = m.listAll(true).memories.find(x => x.id === "old")
  assert.ok(old.tags.includes("pinned")); assert.ok(!old.invalidAt); assert.equal(old.content, "我喜欢散步")
})
await test("late DELETE detects in-place content change even with unchanged timestamp", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () => {
    m.listAll(true).memories.find(x => x.id === "old").content = "我喜欢游泳"
    return JSON.stringify({memory: [{id: "old", event: "DELETE", factIds: ["f"]}]})
  })
  assert.ok(!m.listAll(true).memories.find(x => x.id === "old").invalidAt)
})
for (const action of ["delete", "fade", "clear"]) await test(`late result cannot undo ${action}`, async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我喜欢在公园散步")], async () => {
    if (action === "delete") m.deleteMemory("old")
    else if (action === "fade") m.fadeMemoryManually("old")
    else m.clearMemory()
    return JSON.stringify({memory: [{id: "old", event: "UPDATE", text: "我喜欢在公园散步", factIds: ["f"]}]})
  })
  if (action === "clear") assert.equal(m.listAll(true).memories.length, 0)
  else if (action === "delete") assert.ok(m.listDeletedMemories().some(x => x.id === "old"))
  else assert.ok(m.listAll(true).memories.find(x => x.id === "old").fadedAt)
})
await test("one stale candidate does not veto another valid decision", async m => {
  seed([item("a", "我步行上班"), item("b", "我骑车上班")])
  const r = await m.applyLlmMemoryDecision([item("f", "我现在改坐公交上班")], async () => {
    m.pinMemory("a", true)
    return JSON.stringify({memory: ["a", "b"].map(id => ({id, event: "DELETE", factIds: ["f"]}))})
  })
  assert.equal(r.invalidated, 1)
  assert.ok(!m.listAll(true).memories.find(x => x.id === "a").invalidAt)
  assert.ok(m.listAll(true).memories.find(x => x.id === "b").invalidAt)
})
await test("an unverified paraphrase in NONE is preserved with the independent fact", async m => {
  seed([item("old", "我喜欢在公园散步")])
  await m.applyLlmMemoryDecision([item("walk", "我最爱到公园漫步"), item("blue", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: [{id: "old", event: "NONE", factIds: ["walk"]}]}))
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
  assert.ok(m.listAll().memories.some(x => x.id === "walk"))
})
await test("NONE cannot swallow an unrelated fact even when explicitly linked", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我喜欢游泳")], async () =>
    JSON.stringify({memory: [{id: "old", event: "NONE", factIds: ["f"]}]}))
  assert.ok(m.listAll().memories.some(x => x.id === "f"))
})
await test("a new positive interest cannot invalidate another positive interest", async m => {
  seed([item("old", "我喜欢猫")])
  await m.applyLlmMemoryDecision([item("new", "我喜欢猫毛")], async () =>
    JSON.stringify({memory: [{id: "old", event: "DELETE", factIds: ["new"]}]}))
  assert.equal(m.listAll().memories.length, 2)
  assert.ok(!m.listAll(true).memories.find(x => x.id === "old").invalidAt)
})
await test("every automatic assertion needs factual user evidence", async m => {
  const mentions = (text, fact) => m.textMentionsMemory(text, {content: fact}) || text.includes(fact)
  const messages = [{role: "user", content: "我喜欢猫。"}, {role: "assistant", content: "我是医生。"}]
  assert.equal(m.supportedAutomaticFact("用户喜欢猫", messages, mentions), true)
  assert.equal(m.supportedAutomaticFact("我是医生", messages, mentions), false)
  assert.equal(m.supportedAutomaticFact("用户喜欢猫；我是医生", messages, mentions), false)
  assert.equal(m.supportedAutomaticFact("用户喜欢猫", [{role: "user", content: "如果我喜欢猫，会怎么样？"}], mentions), false)
  assert.equal(m.supportedAutomaticFact("用户喜欢猫", [{role: "user", content: "朋友喜欢猫。"}], mentions), false)
  assert.equal(m.supportedAutomaticFact("用户喜欢猫", [{role: "user", content: "我不喜欢猫。"}], mentions), false)
})
await test("smart extraction cannot promote assistant context or compound unsupported claims", async m => {
  await m.extractMemoriesSmart("我喜欢猫", async prompt => prompt.includes("记忆库管理员") ? "[]" :
    JSON.stringify({facts: ["我喜欢猫；我是医生", "我在杭州工作", "我喜欢猫"]}),
  [{role: "assistant", content: "你是医生，在杭州工作。"}])
  await m.flushMemoryPersist(); m.reloadMemory()
  const contents = m.listAll(true).memories.map(x => x.content).join("\n")
  assert.match(contents, /喜欢猫/)
  assert.doesNotMatch(contents, /医生|杭州/)
})
await test("linked UPDATE preserves an independent fact and its own evidence time", async m => {
  seed([item("old", "我喜欢散步")])
  const r = await m.applyLlmMemoryDecision([item("walk", "我喜欢在公园散步", {sourceTs: 100}),
    item("blue", "我偏爱靛蓝色", {sourceTs: 999})], async () =>
    JSON.stringify({memory: [{id: "old", event: "UPDATE", text: "我喜欢在公园散步", factIds: ["walk"]}]}))
  assert.equal(r.updated, 1)
  assert.equal(m.listAll().memories.find(x => x.id === "old").sourceTs, 100)
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
})
await test("a shorter UPDATE that is not stored cannot consume a new fact", async m => {
  const original = "我喜欢每天下班之后在公园散步"
  seed([item("old", original)])
  await m.applyLlmMemoryDecision([item("f", "我喜欢游泳")], async () =>
    JSON.stringify({memory: [{id: "old", event: "UPDATE", text: "我喜欢游泳", factIds: ["f"]}]}))
  assert.equal(m.listAll().memories.find(x => x.id === "old").content, original)
  assert.ok(m.listAll().memories.some(x => x.content === "我喜欢游泳"))
})
await test("an unchanged UPDATE cannot consume an unrelated linked fact", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: [{id: "old", event: "UPDATE", text: "我喜欢散步", factIds: ["f"]}]}))
  assert.ok(m.listAll().memories.some(x => x.content === "我偏爱靛蓝色"))
})
for (const factIds of [[], ["missing"], ["f", 1], null]) await test(`invalid fact links ${JSON.stringify(factIds)} cannot absorb`, async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: [{id: "old", event: "NONE", factIds}]}))
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
})
await test("unlinked legacy NONE cannot swallow a merely recalled fact", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: [{id: "old", event: "NONE"}]}))
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
})
await test("UPDATE cannot smuggle an unsupported identity alongside a valid fact", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我喜欢在公园散步")], async () =>
    JSON.stringify({memory: [{id: "old", event: "UPDATE", text: "我喜欢在公园散步；我是医生", factIds: ["f"]}]}))
  assert.ok(m.listAll(true).memories.every(x => !x.content.includes("医生")))
  assert.ok(m.listAll().memories.some(x => x.content.includes("公园")))
})
await test("conflicting operations cannot absorb facts or invalidate a target", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("f", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: ["NONE", "DELETE"].map(event => ({id: "old", event, factIds: ["f"]}))}))
  assert.ok(!m.listAll(true).memories.find(x => x.id === "old").invalidAt)
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
})
await test("NONE for walking cannot swallow an independent colour fact", async m => {
  seed([item("old", "我喜欢散步")])
  await m.applyLlmMemoryDecision([item("walk", "我喜欢散步"), item("blue", "我偏爱靛蓝色")], async () =>
    JSON.stringify({memory: [{id: "old", event: "NONE", factIds: ["walk"]}]}))
  assert.ok(m.listAll().memories.some(x => x.content.includes("靛蓝")))
})
for (const budget of [300, 16000]) await test(`actual text parts obey ${budget} character budget`, async m => {
  const messages = [{role: "user", content: "预览", ts: 1, parts: [{type: "text", text: "长".repeat(budget + 100)}]}]
  assert.throws(() => m.budgetChatMessages(messages, budget), /预算/)
})
await test("non-stream cancellation during preparation never dispatches", async m => {
  const abort = new AbortController(); let calls = 0
  window.NoriChat.chatRequest = id => {calls++; window.__noriChatRes(JSON.stringify({requestId: id, ok: true, content: "wrong"}))}
  const result = await m.sendChat("url", "key", "model", [], false, {signal: abort.signal, prepareMessages: () => {abort.abort(); return []}})
  assert.equal(result.ok, false); assert.equal(calls, 0)
})
await test("non-stream serialization failure returns a terminal result", async m => {
  const parts = []; parts.push({type: "text", text: parts})
  const result = await m.sendChat("url", "key", "model", [{role: "user", content: "x", parts}])
  assert.equal(result.ok, false)
})
await test("dispatched bookkeeping exception does not turn a sent request into failure", async m => {
  window.NoriChat.chatRequest = id => {const callback = window.__noriChatRes; setTimeout(() => callback(JSON.stringify({requestId: id, ok: true, content: "ok"})), 0)}
  const result = await m.sendChat("url", "key", "model", [], false, {onDispatched: () => {throw Error("bookkeeping")}})
  assert.equal(result.ok, true)
})
await test("malformed stream done is failure, not empty success", async m => {
  window.NoriChat.chatStream = () => queueMicrotask(() => window.__noriChatDone("{broken"))
  const result = await m.sendChatStream("url", "key", "model", [], {onDelta() {}, onDone() {}, onError() {}})
  assert.equal(result.ok, false)
})
await test("old stream terminal cannot display again or remove a new callback", async m => {
  let oldDone, displayed = 0
  window.NoriChat.chatStream = () => {}
  const cb = {onDelta() {}, onDone() {displayed++}, onError() {}}
  const first = m.sendChatStream("url", "key", "model", [], cb)
  await setImmediate(); oldDone = window.__noriChatDone; oldDone('{"ok":true,"content":"first"}'); await first
  const second = m.sendChatStream("url", "key", "model", [], cb)
  await setImmediate(); const currentDone = window.__noriChatDone
  oldDone('{"ok":true,"content":"late"}')
  const kept = window.__noriChatDone === currentDone
  currentDone('{"ok":true,"content":"second"}'); await second
  assert.equal(kept, true); assert.equal(displayed, 2)
})
await test("a synchronous reentrant done callback displays exactly once", async m => {
  let done, count = 0
  window.NoriChat.chatStream = () => {done = window.__noriChatDone; done('{"ok":true,"content":"original"}')}
  const r = await m.sendChatStream("url", "key", "model", [], {onDelta() {}, onError() {}, onDone() {
    if (++count === 1) done('{"ok":true,"content":"reentrant"}')
  }})
  assert.equal(count, 1); assert.equal(r.content, "original")
})
await test("native stop reentry cannot replace a cancelled terminal", async m => {
  const abort = new AbortController(); let count = 0, error
  window.NoriChat.chatStream = () => {error = window.__noriChatError}
  window.NoriChat.chatStop = () => error('{"message":"native reentry"}')
  const request = m.sendChatStream("url", "key", "model", [], {onDelta() {}, onDone() {}, onError() {count++}}, false, abort.signal)
  await setImmediate(); abort.abort()
  const r = await request
  assert.equal(count, 1); assert.equal(r.cancelled, true); assert.equal(r.message, "已停止")
})
await test("native synchronous completion followed by throw cannot display failure", async m => {
  let done = 0, errors = 0
  window.NoriChat.chatStream = () => {window.__noriChatDone('{"ok":true,"content":"ok"}'); throw Error("after completion")}
  const r = await m.sendChatStream("url", "key", "model", [], {onDelta() {}, onDone() {done++}, onError() {errors++}})
  assert.equal(r.ok, true); assert.equal(done, 1); assert.equal(errors, 0)
})
for (const stream of [false, true]) await test(`pending ${stream ? "stream" : "non-stream"} prepare is cancellable and releases its queue`, async m => {
  const abort = new AbortController(); let release, dispatched = 0, result
  const ready = new Promise(resolve => {release = resolve})
  window.NoriChat.chatRequest = id => {dispatched++; window.__noriChatRes(JSON.stringify({requestId: id, ok: true, content: "ok"}))}
  window.NoriChat.chatStream = () => {dispatched++; window.__noriChatDone('{"ok":true,"content":"ok"}')}
  const options = {signal: abort.signal, prepareMessages: () => ready}
  const call = opts => stream ? m.sendChatStream("url", "key", "model", [], {onDelta() {}, onDone() {}, onError() {}}, false, opts?.signal, opts)
    : m.sendChat("url", "key", "model", [], false, opts)
  const request = call(options)
  await setImmediate(); abort.abort()
  try {
    result = await Promise.race([request, new Promise(resolve => setTimeout(() => resolve(null), 100))])
    assert.ok(result, "cancel must settle while preparation is still pending")
    assert.equal(result.ok, false); assert.equal(dispatched, 0)
    assert.equal((await call()).ok, true)
  } finally {release([]); await request}
  await setImmediate(); assert.equal(dispatched, 1, "late preparation cannot dispatch")
})
await test("preparation timeout gives a terminal result without native dispatch", async m => {
  window.__noriPrepareTimeoutMs = 15
  let release, dispatched = 0
  window.NoriChat.chatRequest = () => {dispatched++}
  const request = m.sendChat("url", "key", "model", [], false, {prepareMessages: () => new Promise(resolve => {release = resolve})})
  let result
  try {
    result = await Promise.race([request, new Promise(resolve => setTimeout(() => resolve(null), 100))])
    assert.ok(result, "preparation must have its own bounded timeout"); assert.equal(result.ok, false)
    assert.equal(dispatched, 0)
  } finally {release([])}
})

await test("unknown memory schema cannot be overwritten by an empty projection", async m => {
  const raw = JSON.stringify({schemaVersion: 99, memories: [item("future", "旧资料")], summaries: []})
  files.set("memory.json", raw); m.reloadMemory(); m.addMemoriesFromText("我喜欢猫")
  assert.equal(await m.flushMemoryPersist(), false); assert.equal(files.get("memory.json"), raw)
})
await test("two corrupt replicas preserve bytes and report unsaved", async m => {
  files.set("memory.json", "{broken-main"); files.set("memory.json.bak", "{broken-backup")
  m.reloadMemory(); m.addMemoriesFromText("我喜欢猫")
  assert.equal(await m.flushMemoryPersist(), false)
  assert.equal(files.get("memory.json"), "{broken-main"); assert.equal(files.get("memory.json.bak"), "{broken-backup")
})
await test("native authority owns publication without generic replica writes", async m => {
  let calls = 0
  window.NoriChat.readMemoryStore = () => JSON.stringify({status: "ok", content: files.get("memory.json")})
  window.NoriChat.commitMemoryStore = (expected, content) => {
    calls++; if (files.get("memory.json") !== expected) return "conflict"
    assert.equal(JSON.parse(content).revision, (JSON.parse(expected).revision ?? 0) + 1)
    files.set("memory.json", content); return "ok"
  }
  window.NoriChat.writeFile = (name, content) => {
    assert.ok(!["memory.json", "memory.json.bak"].includes(name), "generic write bypass")
    files.set(name, content); return "ok"
  }
  m.addMemoriesFromText("我喜欢猫"); assert.equal(await m.flushMemoryPersist(), true)
  assert.ok(calls > 0); assert.ok(JSON.parse(files.get("memory.json")).memories.some(x => x.content.includes("猫")))
})
await test("native publication failure retries the next durable revision", async m => {
  let fail = true
  window.NoriChat.readMemoryStore = () => JSON.stringify({status: "ok", content: files.get("memory.json")})
  window.NoriChat.commitMemoryStore = (expected, content) => {
    if (files.get("memory.json") !== expected) return "conflict"
    assert.equal(JSON.parse(content).revision, (JSON.parse(expected).revision ?? 0) + 1)
    if (fail) return "err:disk-full"
    files.set("memory.json", content); return "ok"
  }
  m.addMemoriesFromText("我喜欢猫")
  assert.equal(await m.flushMemoryPersist(), false)
  fail = false
  assert.equal(await m.flushMemoryPersist(), true)
  m.reloadMemory()
  assert.ok(m.listAll().memories.some(x => x.content.includes("猫")))
})
for (const [code, message] of [["err:read", "暂停保存"], ["err:schema", "不支持的版本"],
  ["err:corrupt", "文件损坏"], ["err:diverged", "副本存在冲突"]]) {
  await test(`native ${code} preserves data and gives a readable explanation`, async m => {
    const original = files.get("memory.json")
    window.NoriChat.readMemoryStore = () => JSON.stringify({status: "error", message: code})
    m.addMemoriesFromText("我喜欢猫")
    assert.equal(await m.flushMemoryPersist(), false)
    assert.equal(files.get("memory.json"), original)
    assert.ok(m.memoryHealth().lastPersistError.includes(message))
    assert.ok(!m.memoryHealth().lastPersistError.includes("err:"))
  })
}
await test("deletion receipts beyond 800 prevent old-view revival", async m => {
  seed(Array.from({length: 805}, (_, i) => item("old-" + i, "资料编号" + i)))
  for (let i = 0; i < 805; i++) assert.equal(m.deleteMemory("old-" + i), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(JSON.parse(files.get("memory.json")).tombstones.length, 805)
  const stale = JSON.parse(files.get("memory.json")); stale.memories.push(item("old-0", "资料编号0")); stale.tombstones = []
  files.set("memory.json", JSON.stringify(stale)); m.addMemoriesFromText("我喜欢猫"); await m.flushMemoryPersist()
  assert.ok(!m.listAll().memories.some(x => x.id === "old-0"))
})
await test("completed goal stays in history after reload and does not trigger care", async m => {
  seed([item("goal", "考雅思七分", {type: "project", tags: ["goal"]})])
  assert.deepEqual(await m.pruneDoneGoals("我雅思考完了", async () => '{"done":[{"id":"goal"}]}'), ["考雅思七分"])
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listGoals().length, 0); assert.equal(m.listDeletedMemories().length, 0)
  const history = m.listInvalidMemories().find(x => x.id === "goal")
  assert.equal(history.content, "考雅思七分"); assert.equal(history.goalOutcome, "completed"); assert.equal(m.goalCarePrompt(), "")
})
await test("late goal completion cannot close a changed candidate", async m => {
  seed([item("goal", "考雅思七分", {type: "project", tags: ["goal"]})])
  await m.pruneDoneGoals("我雅思考完了", async () => {m.pinMemory("goal", true); return '{"done":[{"id":"goal"}]}'})
  assert.equal(m.listGoals().length, 1)
})
await test("goal preparation is read-only until dispatched", async m => {
  const before = Date.now() - 5 * 86400000
  seed([item("goal", "考雅思七分", {type: "project", tags: ["goal"], createdAt: before, updatedAt: before})])
  const first = m.selectGoalCare(); assert.ok(first)
  assert.equal(m.goalCarePrompt(), first.prompt); assert.equal(m.goalCarePrompt(), first.prompt)
  assert.equal(m.listGoals()[0].updatedAt, before)
  assert.equal(m.commitGoalCare(first), true); assert.equal(m.selectGoalCare(), null)
})
await test("live user evidence retains message identity and original offset", async m => {
  const source = {role: "user", content: "我喜欢猫", id: "submitted-user", ts: 1731000000000, utcOffsetMinutes: 480, origin: "input"}
  await m.extractMemoriesSmart(source.content, null, [], source); await m.flushMemoryPersist(); m.reloadMemory()
  const fact = m.listAll().memories.find(x => x.content.includes("猫"))
  assert.deepEqual(fact.sourceMessages, [{id: source.id, ts: source.ts, utcOffsetMinutes: 480}])
})
await test("repeated confirmations and concurrent views preserve all source identities", async m => {
  const first = {id: "source-1", ts: 100, utcOffsetMinutes: 480}
  const second = {id: "source-2", ts: 100, utcOffsetMinutes: 345}
  const old = item("old", "我喜欢猫", {sourceMessages: [first], sourceTs: 100})
  const fresh = item("fresh", old.content, {sourceMessages: [second], sourceTs: 100})
  const updated = m.mergeMemories([fresh], [old]).updated[0]
  assert.ok(updated); assert.deepEqual(updated.sourceMessages, [first, second])
  assert.equal(m.mergeMemories([fresh], [updated]).updated.length, 0)
  const without = {...old, sourceMessages: undefined}
  assert.deepEqual(m.mergeMemories([fresh], [without]).updated[0].sourceMessages, [second])
  const view = {...old, sourceMessages: [second], updatedAt: old.updatedAt + 1}
  const merged = m.mergeStores({schemaVersion: 2, memories: [old], summaries: []},
    {schemaVersion: 2, memories: [view], summaries: []})
  assert.deepEqual(merged.memories[0].sourceMessages, [first, second])
})
await test("manual organize summarizes the site topic and keeps the final decision", async m => {
  const messages = [
    {role: "user", content: "你能看到示例网站了吗 这是你的家呀 你好呀"},
    {role: "user", content: "我周六上线。"},
    ...Array.from({length: 10}, () => ({role: "user", content: "嘿嘿"})),
    {role: "assistant", content: "我建议先看预览页。"},
    {role: "user", content: "我改为周日上线。"},
    ...Array.from({length: 20}, () => ({role: "assistant", content: "最近的话，不应出现在本批。"})),
  ].map((message, index) => ({...message, ts: 1700000100000 + index}))
  const ok = await m.summarizeIfNeeded(messages, async prompt => {
    assert.match(prompt, /\[14\].*我改为周日上线/)
    assert.ok(!prompt.includes("不应出现在本批"))
    return '[1,2,13,14] Nori 提议先查看网站预览，用户最后把上线时间从周六改到了周日。\n===MEM===\n{"items":[]}'
  }, true, true)
  assert.equal(ok, true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listAll().summaries[0].content, "Nori 提议先查看网站预览，用户最后把上线时间从周六改到了周日。")
  assert.equal(m.safeTrimDrop(messages.length), 14)
})
await test("summary rejects old raw excerpts, unverifiable claims and blocked evidence without trimming", async m => {
  seed([item("secret", "我喜欢香菜"), item("inactive", "我喜欢跑步", {fadedAt: 100})])
  assert.equal(m.deleteMemory("secret"), true)
  const messages = [
    {role: "user", content: "我喜欢香菜。"},
    {role: "user", content: "我喜欢跑步。"},
    {role: "user", content: "我在做一款本地笔记应用。"},
    {role: "user", origin: "touch", content: "我在经营书店。"},
    {role: "assistant", content: "用户计划明天发布一款游戏。"},
    ...Array.from({length: 20}, () => ({role: "user", content: "还有吗？"})),
  ].map((message, index) => ({...message, ts: 1700000100000 + index}))
  for (const text of ["我在做一款本地笔记应用。", "[1] 话题：香菜", "[4] 话题：书店", "[99] 话题：本地笔记应用"]) {
    assert.equal(await m.summarizeIfNeeded(messages, async () => `${text}\n===MEM===\n{"items":[]}`, true, true), false)
  }
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listAll().summaries.length, 0)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})
await test("unusable excerpts and contradicting details never unlock trimming", async m => {
  const messages = [
    {role: "user", id: "actual", content: "周日下午再核对预览页。".repeat(18)},
    {role: "assistant", id: "response", content: "我先把截图和清单整理好。"},
    {role: "user", id: "touch", origin: "touch", content: "要删除的互动"},
    ...Array.from({length: 20}, () => ({role: "user", content: "近期对话"})),
  ].map((message, index) => ({...message, ts: 1700000100000 + index}))
  for (const output of ["[1,2] 用户已在周六发布产品。", "[2] 用户把截图整理好了。", "[1] 用户检查了 12 张图片。",
    "[2] Nori 原话：我先把截图和清单整理好。", "[2] 我先把截图和清单整理好。", "[1] 用户节选：周日下午再核对预览页。", "[1,2]", ""]) {
    let calls = 0
    assert.equal(await m.summarizeIfNeeded(messages, async () => {
      calls++
      return `${output}\n===MEM===\n{"items":[]}`
    }, true, true), false)
    assert.equal(calls, /周六|截图整理好了|12 张/.test(output) ? 2 : 1)
    assert.equal(m.safeTrimDrop(messages.length), 0)
    assert.equal(m.listAll().summaries.length, 0)
  }
})

await test("summary accepts equivalent ordinary time and date notation", async m => {
  const messages = Array.from({length: 21}, (_, index) => ({role: "user", ts: 1700000100000 + index,
    content: index ? "后续聊天" : "我打算五月十二日下午两点看预览。"}))
  assert.equal(await m.summarizeIfNeeded(messages, async () =>
    '[1] 用户计划5月12日下午 2 点查看预览。\n===MEM===\n{"items":[]}', true, true), true)
  assert.equal(m.listAll().summaries[0].content, "用户计划5月12日下午 2 点查看预览。")
  assert.equal(m.safeTrimDrop(messages.length), 1)
})

await test("organize keeps the verified sentences and supported memories when part of the summary conflicts", async m => {
  const messages = [
    {role: "user", content: "周日再上线。"},
    {role: "user", content: "我喜欢种花。"},
    {role: "assistant", content: "可以先备份文件。"},
    ...Array.from({length: 20}, () => ({role: "user", content: "后续聊天"})),
  ].map((message, index) => ({...message, id: `partial-${index}`, ts: 1700000100000 + index}))
  const output = '[1,3] 用户已经在周六上线。Nori 提议先做文件备份。\n[2] 用户谈到种花是自己的兴趣。\n===MEM===\n' +
    JSON.stringify({items: [
      {type: "preference", content: "我喜欢种花", importance: .9},
      {type: "fact", content: "我叫阿夏", importance: .9},
    ]})
  let calls = 0
  assert.equal(await m.summarizeIfNeeded(messages, async () => { calls++; return output }, true, true), false)
  assert.equal(calls, 1)
  assert.equal(await m.flushMemoryPersist(), true)
  m.reloadMemory()
  assert.equal(m.listAll().summaries[0].content, "Nori 提议先做文件备份。\n用户谈到种花是自己的兴趣。")
  assert.equal(m.listAll().summaries[0].partial, true)
  assert.deepEqual(m.listAll().memories.map(memory => memory.content), ["我喜欢种花"])
  assert.equal(m.safeTrimDrop(messages.length), 0)
  assert.equal(m.organizeProgress(messages).pending, 3)
  assert.match(m.memoryHealth().lastOrganize.note, /部分完成.*摘要.*记忆.*原文/)
})

await test("a late partial summary never replaces the complete copy in another window", async m => {
  const start = 1700000100000
  const messages = Array.from({length: 22}, (_, index) => ({role: "user", ts: start + index,
    content: index === 0 ? "周日上线。" : index === 1 ? "我喜欢种花。" : "后续聊天"}))
  const full = {id: m.summaryIdFor(messages.slice(0, 2), 0), createdAt: start + 100, msgCount: 2, tokenCount: 10,
    content: "用户安排周日上线，并提到平时喜欢种花。"}
  const partial = {...full, createdAt: full.createdAt + 1, partial: true, content: "用户说过种花是自己的爱好。"}
  const snapshot = summaries => ({schemaVersion: 2, memories: [], summaries})
  for (const [a, b] of [[full, partial], [partial, full]]) {
    assert.deepEqual(m.mergeStores(snapshot([a]), snapshot([b])).summaries, [full])
  }
  const ok = await m.summarizeIfNeeded(messages, async () => {
    seed([], {revision: 1, summaries: [full], summarizedMsgCount: 2})
    return '[1] 用户选了周六上线。\n[2] 用户说过种花是自己的爱好。\n===MEM===\n{"items":[]}'
  }, true, true)
  assert.equal(ok, false)
  assert.deepEqual(m.listAll().summaries.map(summary => summary.content), [full.content])
})

await test("automatic organize passes a failed batch and trims only after the original gap is repaired", async m => {
  const start = 1700000100000
  const messages = Array.from({length: 70}, (_, index) => ({role: "user", ts: start + index, id: `conversation-${index}`,
    content: index < 25 ? "讨论阳台布置。" : index < 50 ? "讨论网站发布。" : "近期聊天"}))
  let failures = 0
  for (let attempt = 0; attempt < 3; attempt++) assert.equal(await m.summarizeIfNeeded(messages, async prompt => {
    failures++
    assert.match(prompt, /阳台布置/)
    assert.doesNotMatch(prompt, /网站发布/)
    return ""
  }), false)
  assert.equal(failures, 3)
  await m.flushMemoryPersist(); m.reloadMemory()
  const progress = m.organizeProgress(messages)
  assert.equal(progress.pending, 25)
  assert.equal(progress.deferred, 1)
  assert.ok(progress.retryKey)
  assert.equal(await m.summarizeIfNeeded(messages, async prompt => {
    assert.match(prompt, /网站发布/)
    assert.doesNotMatch(prompt, /阳台布置/)
    return '[1] 用户谈到了准备发布网站的事。\n===MEM===\n{"items":[]}'
  }), true)
  assert.equal(m.safeTrimDrop(messages.length), 0)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.organizeProgress(messages).pending, 0)
  assert.equal(m.organizeProgress(messages).deferred, 1)
  assert.equal(await m.summarizeIfNeeded(messages, async prompt => {
    assert.match(prompt, /阳台布置/)
    assert.doesNotMatch(prompt, /网站发布/)
    return '[1] 用户谈到了如何布置阳台。\n===MEM===\n{"items":[]}'
  }, true, true, progress.retryKey), true)
  assert.equal(m.organizeProgress(messages).deferred, 0)
  assert.equal(m.safeTrimDrop(messages.length), 50)
  assert.equal(m.listAll().summaries.length, 2)
})

await test("a batch already blocked in the previous version can advance on the next automatic trigger", async m => {
  const start = 1700000100000
  const messages = Array.from({length: 70}, (_, index) => ({role: "user", ts: start + index,
    content: index < 25 ? "我在布置阳台。" : index < 50 ? "我在学习编织。" : "后续聊天"}))
  seed([], {organizeRetry: {id: m.summaryIdFor(messages.slice(0, 25), 0), at: start, attempts: 3, ok: false}})
  let calls = 0
  assert.equal(await m.summarizeIfNeeded(messages, async prompt => {
    calls++
    assert.match(prompt, /学习编织/)
    assert.doesNotMatch(prompt, /布置阳台/)
    return '[1] 用户分享了学编织的进展。\n===MEM===\n{"items":[]}'
  }), true)
  assert.equal(calls, 1)
  assert.equal(m.organizeProgress(messages).deferred, 1)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})

await test("a changed original cannot be used to retry a deferred batch by position", async m => {
  const messages = Array.from({length: 45}, (_, index) => ({role: "user", ts: 1700000100000 + index,
    id: `message-${index}`, content: "学习拍照"}))
  for (let attempt = 0; attempt < 3; attempt++) await m.summarizeIfNeeded(messages, async () => "")
  const key = m.organizeProgress(messages).retryKey
  assert.ok(key)
  const changed = messages.map((message, index) => index === 4 ? {...message, content: "学习绘画"} : message)
  let calls = 0
  assert.equal(await m.summarizeIfNeeded(changed, async () => { calls++; return "" }, true, true, key), false)
  assert.equal(calls, 0)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})

await test("a deferred batch remains identifiable after trimming the safe prefix and inserting a placeholder", async m => {
  const messages = Array.from({length: 95}, (_, index) => ({role: "user", ts: 1700000100000 + index, id: `source-${index}`,
    content: index < 25 ? "旧批阅读计划" : index < 50 ? "中间批阳台计划" : index < 75 ? "后面批网站计划" : "近期聊天"}))
  const output = text => `[1] ${text}\n===MEM===\n{"items":[]}`
  assert.equal(await m.summarizeIfNeeded(messages, async () => output("用户聊了以后怎么读书。")), true)
  for (let attempt = 0; attempt < 3; attempt++) await m.summarizeIfNeeded(messages, async () => "")
  assert.equal(await m.summarizeIfNeeded(messages, async () => output("用户聊了网站的安排。")), true)
  assert.equal(m.safeTrimDrop(messages.length), 25)
  const key = m.organizeProgress(messages).retryKey
  const retained = [{role: "system", content: "早期聊天已归档"}, ...messages.slice(25)]
  m.notifyHistoryTrimmed(25)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.organizeProgress(retained).retryKey, key)
  assert.equal(m.safeTrimDrop(retained.length), 0)
  assert.equal(await m.summarizeIfNeeded(retained, async prompt => {
    assert.match(prompt, /中间批阳台计划/)
    assert.doesNotMatch(prompt, /早期聊天已归档|后面批网站计划/)
    return output("用户聊了如何安排阳台。")
  }, true, true, key), true)
  assert.equal(m.safeTrimDrop(retained.length), 51)
})
await test("an unusable summary can still save memories with usable original evidence", async m => {
  const start = 1700000100000
  seed([item("removed", "我喜欢香菜", {sourceMessages: [{id: "removed-source", ts: start + 1}]})])
  assert.ok(m.deleteMemory("removed"))
  const messages = [
    {role: "user", id: "good-source", content: "我喜欢种花。"},
    {role: "user", id: "removed-source", content: "我喜欢香菜。"},
    ...Array.from({length: 43}, () => ({role: "user", content: "后续聊天"})),
  ].map((message, index) => ({...message, ts: start + index}))
  const output = '[1] Nori 建议改到周六。\n===MEM===\n' + JSON.stringify({items: [
    {type: "preference", content: "我喜欢种花", importance: .9},
    {type: "preference", content: "我喜欢香菜", importance: .9},
    {type: "fact", content: "我叫阿夏", importance: .9},
  ]})
  let calls = 0
  for (let attempt = 0; attempt < 2; attempt++) assert.equal(await m.summarizeIfNeeded(messages,
    async () => { calls++; return output }), false)
  assert.equal(calls, 2)
  const memories = m.listAll().memories
  assert.deepEqual(memories.map(memory => memory.content), ["我喜欢种花"])
  assert.equal(memories[0].sourceMessages[0].id, "good-source")
  assert.equal(m.listAll().summaries.length, 0)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})

for (const [reply, expected] of [
  ['```text\n### 历史总结\n- ［1］ 话题：种花\n```', '聊到种花。'],
  ['【第一部分：历史总结】\n[1] 话题：种花', '聊到种花。'],
  ['[1,2] 用户喜欢种花。用户叫小红。', '用户喜欢种花。用户叫小红。'],
  ['**第一部分：历史总结**\n- **【１、２】** 用户喜欢种花，名字是小红。', '用户喜欢种花，名字是小红。'],
  ['用户喜欢种花，名字是小红。 [1][2]', '用户喜欢种花，名字是小红。'],
  ['```markdown\n### 历史总结\n[1–2] 用户喜欢种花，名字是小红。', '用户喜欢种花，名字是小红。'],
]) {
  await test(`manual organize accepts verifiable summaries with presentation differences: ${reply}`, async m => {
    const messages = [
      {role: "user", content: "我喜欢种花。"},
      {role: "user", content: "我叫小红。"},
      ...Array.from({length: 20}, () => ({role: "assistant", content: "近期对话"})),
    ].map((message, index) => ({...message, ts: 1700000100000 + index}))
    let calls = 0
    assert.equal(await m.summarizeIfNeeded(messages, async () => {
      calls++
      return `${reply}\n===MEM===\n{"items":[]}`
    }, true, true), true)
    assert.equal(calls, 1)
    assert.equal(m.listAll().summaries[0].content, expected)
    assert.equal(m.safeTrimDrop(messages.length), 2)
  })
}
for (const [reply, reason] of [
  ["用户喜欢种花。", /引用标注/],
  ["[1–3] 用户喜欢种花。", /编号超出/],
  ["[2–1] 用户喜欢种花。", /编号顺序/],
  ["【1–2】 用户喜欢种花。 [99]", /编号超出/],
  ["【1–2】 用户喜欢种花。", /原消息已不可用/],
]) {
  await test(`failed manual summary preserves history and identifies the citation error: ${reply}`, async m => {
    const messages = [
      {role: "user", content: "我喜欢种花。"},
      {role: "user", origin: "touch", content: "我戳了戳 Nori。"},
      ...Array.from({length: 20}, () => ({role: "assistant", content: "近期对话"})),
    ].map((message, index) => ({...message, id: `summary-${index}`, ts: 1700000100000 + index}))
    let calls = 0
    assert.equal(await m.summarizeIfNeeded(messages, async () => {
      calls++
      return `${reply}\n===MEM===\n{"items":[]}`
    }, true, true), false)
    assert.equal(calls, reason.source === "引用标注" ? 2 : 1)
    assert.match(m.memoryHealth().lastOrganize.note, reason)
    assert.equal(m.safeTrimDrop(messages.length), 0)
    assert.deepEqual(m.listAll().summaries, [])
  })
}
await test("manual organize retries missing citations once with a structured summary", async m => {
  const messages = [
    {role: "user", id: "retry-user", content: "我决定周日上线网站。"},
    {role: "assistant", id: "retry-assistant", content: "可以一起做封面。"},
    ...Array.from({length: 20}, () => ({role: "assistant", content: "近期对话"})),
  ].map((message, index) => ({...message, ts: 1700000100000 + index}))
  const summary = "用户选定周日发布网站，Nori 提议合作设计封面。"
  let calls = 0
  assert.equal(await m.summarizeIfNeeded(messages, async (prompt, sourceAvailable) => {
    if (++calls === 1) return "初次摘要没有引用。"
    assert.match(prompt, /"refs"/)
    assert.doesNotMatch(prompt, /初次摘要没有引用|近期对话/)
    assert.equal(sourceAvailable(), true)
    return '```json\n' + JSON.stringify({summary: [{refs: [1, 2], text: summary}], items: []}) + '\n```'
  }, true, true), true)
  assert.equal(calls, 2)
  const [saved] = m.listAll().summaries
  assert.equal(saved.content, summary)
  assert.deepEqual(saved.evidence.ids, ["retry-user", "retry-assistant"])
  assert.equal(m.safeTrimDrop(messages.length), 2)
})

await test("a structured retry cannot save sources removed while it is pending", async m => {
  const at = 1700000100000
  seed([item("flowers", "我喜欢种花", {sourceMessages: [{id: "retry-source", ts: at}]})])
  const messages = [{role: "user", id: "retry-source", content: "我喜欢种花。"},
    ...Array.from({length: 20}, () => ({role: "assistant", content: "近期对话"}))]
    .map((message, index) => ({...message, ts: at + index}))
  let calls = 0
  const available = []
  assert.equal(await m.summarizeIfNeeded(messages, async (_prompt, sourceAvailable) => {
    if (++calls === 1) return "用户谈到花卉。"
    available.push(sourceAvailable())
    assert.equal(m.deleteMemory("flowers"), true)
    available.push(sourceAvailable())
    return JSON.stringify({summary: [{refs: [1], text: "用户谈到种植花卉是自己的兴趣。"}], items: []})
  }, true, true), false)
  assert.equal(calls, 2)
  assert.deepEqual(available, [true, false])
  assert.equal(m.safeTrimDrop(messages.length), 0)
  assert.deepEqual(m.listAll().summaries, [])
})

await test("automatic organize keeps one request when citations are missing", async m => {
  const messages = Array.from({length: 45}, (_, index) => ({
    role: "user", ts: 1700000100000 + index, content: index ? "后续聊天" : "我喜欢种花。",
  }))
  let calls = 0
  assert.equal(await m.summarizeIfNeeded(messages, async () => {
    calls++
    return "用户分享了种植花卉的爱好。"
  }, true), false)
  assert.equal(calls, 1)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})

await test("a structured reply cannot replace an invalid refs field with a citation in its text", async m => {
  const messages = Array.from({length: 21}, (_, index) => ({
    role: "user", ts: 1700000100000 + index, content: index ? "后续聊天" : "我喜欢种花。",
  }))
  const raw = JSON.stringify({summary: [{refs: [-1], text: "用户分享了种植花卉的爱好。 [1]"}], items: []})
  assert.equal(await m.summarizeIfNeeded(messages, async () => raw, true, true), false)
  assert.equal(m.safeTrimDrop(messages.length), 0)
  assert.deepEqual(m.listAll().summaries, [])
})

for (const withMemoryBlock of [true, false]) {
  await test("a single summary response accepts natural paraphrases, AI extraction=" + withMemoryBlock, async m => {
    const messages = [
      {role: "user", id: "release-decision", content: "我决定周日上线网站。"},
      {role: "assistant", id: "artwork", content: "可以一起做封面。"},
      ...Array.from({length: 20}, () => ({role: "assistant", content: "近期对话"})),
    ].map((message, index) => ({...message, ts: 1700000100000 + index}))
    let calls = 0
    const paraphrase = "用户敲定周日发布网页，Nori 提议合作设计封面。"
    assert.equal(await m.summarizeIfNeeded(messages, async prompt => {
      calls++
      assert.match(prompt, /用自然的第三人称转述/)
      assert.match(prompt, /只引用下方实际出现的编号/)
      assert.doesNotMatch(prompt, /\[2,5\]/)
      assert.doesNotMatch(prompt, /选项编号|候选消息|近期对话/)
      return "[1,2] 摘要：" + paraphrase + (withMemoryBlock ? '\n===MEM===\n{"items":[]}' : "")
    }, withMemoryBlock, true), true)
    assert.equal(calls, 1)
    await m.flushMemoryPersist(); m.reloadMemory()
    const [summary] = m.listAll().summaries
    assert.equal(summary.content, paraphrase)
    assert.deepEqual(summary.evidence.ids, ["release-decision", "artwork"])
    assert.equal(m.safeTrimDrop(messages.length), 2)
  })
}
await test("deleting a cited source while the only summary request is pending keeps the original history", async m => {
  const at = 1700000100000
  seed([item("flowers", "我喜欢种花", {sourceMessages: [{id: "source", ts: at}]})])
  const messages = [
    {role: "user", id: "source", content: "我喜欢种花。"},
    ...Array.from({length: 20}, () => ({role: "assistant", content: "近期对话"})),
  ].map((message, index) => ({...message, ts: at + index}))
  let calls = 0
  assert.equal(await m.summarizeIfNeeded(messages, async () => {
    calls++
    assert.equal(m.deleteMemory("flowers"), true)
    await m.flushMemoryPersist()
    return '[1] 用户谈到种植花卉是自己的兴趣。\n===MEM===\n{"items":[]}'
  }, true, true), false)
  assert.equal(calls, 1)
  assert.match(m.memoryHealth().lastOrganize.note, /引用的原消息已不可用/)
  assert.equal(m.safeTrimDrop(messages.length), 0)
  assert.deepEqual(m.listAll().summaries, [])
})
await test("a repeated speaker name cannot advance the automatic summary cursor", async m => {
  const messages = Array.from({length: 45}, (_, i) => ({
    id: `source-${i}`, ts: 1700000100000 + i, role: "assistant",
    content: i === 0 ? "等页面修完了，记得告诉我一声。" : "你好",
  }))
  let calls = 0
  const generic = "[1] 话题：Nori"
  assert.equal(await m.summarizeIfNeeded(messages, async () => {
    calls++
    return calls === 1 ? `${generic}\n===MEM===\n{"items":[]}` : generic
  }), false)
  assert.equal(calls, 1)
  assert.equal(m.safeTrimDrop(messages.length), 0)
  assert.equal(m.listAll().summaries.length, 0)
})
await test("the diagnostic conversation can be summarized as prose with assistant and user evidence", async m => {
  const start = 1700000100000
  const messages = [
    {role: "assistant", content: "修完记得跟 Nori 说一声。"},
    {role: "user", origin: "touch", content: "我戳了戳 Nori。"},
    {role: "assistant", content: "修得怎么样了，还顺利吗？"},
    {role: "user", content: "摸摸"},
    {role: "assistant", content: "被摸头的时候，Nori 的数据流会暖一点。"},
    {role: "user", content: "什么呀"},
    {role: "assistant", content: "Nori 是说，被摸头的时候感觉很舒服。"},
    ...Array.from({length: 20}, () => ({role: "user", content: "后续对话"})),
  ].map((message, index) => ({...message, id: `msg-${index}`, ts: start + index}))
  let calls = 0
  const paraphrase = "Nori 关心修理的进展，希望对方完成后告诉她。用户摸了摸 Nori，Nori 随后解释这种互动让她觉得舒服。"
  assert.equal(await m.summarizeIfNeeded(messages, async prompt => {
    calls++
    assert.doesNotMatch(prompt, /我戳了戳|后续对话/)
    return `[1,3,4,7] ${paraphrase}\n===MEM===\n{"items":[]}`
  }, true, true), true)
  assert.equal(calls, 1)
  const [summary] = m.listAll().summaries
  assert.equal(summary.content, paraphrase)
  assert.deepEqual(summary.evidence.ids, ["msg-0", "msg-2", "msg-3", "msg-6"])
  assert.equal(m.safeTrimDrop(messages.length), 7)
})
for (const outcome of ["saved", "saved excerpt", "missing", "changed", "deleted", "deleted before dispatch", "invalid excerpt"]) {
  await test(`legacy summary rewrite is evidence-checked and leaves the cursor intact: ${outcome}`, async m => {
    const begin = 1700000100000
    const id = `sum-${begin}-${begin + 1}`
    const blockId = id.replace("sum-", "blk-")
    const legacy = {id, createdAt: begin + 100, msgCount: 2, tokenCount: 2,
      content: outcome === "saved excerpt" ? "用户原话：我改为周日检查网站。\nNori 原话：建议先检查预览页。" : "聊到Nori。"}
    let messages = [
      {id: "plan", role: "user", ts: begin, content: "我改为周日检查网站。"},
      {id: "advice", role: "assistant", ts: begin + 1, content: "建议先检查预览页。"},
    ]
    const known = item("known", "我改为周日检查网站", {sourceMessages: [{id: "plan", ts: begin}]})
    seed([known], {summaries: [legacy], summarizedMsgCount: 42, trimmedMsgCount: 40,
      blocks: [{id: blockId, createdAt: legacy.createdAt, fromTs: begin, toTs: begin + 1, msgCount: 2,
        topic: "Nori", summary: legacy.content, itemIds: ["known"]}],
      meta: [{...legacy, id: "meta-old", content: "〔摘要归档：一段日期〕聊到Nori。；讨论了上线时间。"}]})
    assert.doesNotMatch(m.summaryBlock(), /聊到Nori/)
    assert.match(m.summaryBlock(), /讨论了上线时间/)
    assert.equal(m.recentTopicsBlock(), "")
    if (outcome === "missing") messages = messages.slice(1)
    let calls = 0
    const paraphrase = "用户把网站核对安排改到了星期天，Nori 提议从预览页面开始。"
    const result = await m.repairHistorySummary(id, () => messages, async (prompt, sourceAvailable) => {
      calls++
      assert.match(prompt, /\[1\].*用户: 我改为周日检查网站。/)
      assert.doesNotMatch(prompt, /候选消息|选项编号|===MEM===/)
      if (outcome === "deleted before dispatch") {
        assert.equal(m.deleteMemory("known"), true)
        assert.equal(sourceAvailable(), false)
        throw new Error("queue denied the dispatch")
      }
      assert.equal(sourceAvailable(), true)
      if (outcome === "changed") messages = [{...messages[0], content: "换句话"}, messages[1]]
      if (outcome === "deleted") assert.equal(m.deleteMemory("known"), true)
      if (outcome === "invalid excerpt") return "[1] 用户原话：周日检查网站。"
      return "[1,2] " + paraphrase
    })
    assert.equal(calls, outcome === "missing" ? 0 : 1)
    const saved = outcome === "saved" || outcome === "saved excerpt"
    assert.equal(result, saved ? "saved" : outcome === "invalid excerpt" ? "summary" : "source")
    await m.flushMemoryPersist(); m.reloadMemory()
    const persisted = JSON.parse(files.get("memory.json"))
    assert.equal(persisted.summarizedMsgCount, 42)
    assert.equal(persisted.trimmedMsgCount, 40)
    const [summary] = m.listAll().summaries
    assert.equal(summary.id, id)
    assert.equal(summary.createdAt, legacy.createdAt)
    assert.equal(summary.content, saved ? paraphrase : legacy.content)
    if (saved) {
      assert.equal(persisted.blocks[0].summary, summary.content)
      assert.equal(m.recentTopicsBlock(), "")
      assert.deepEqual(persisted.blocks[0].itemIds, ["known"])
      assert.deepEqual(summary.evidence.ids, ["plan", "advice"])
      assert.deepEqual(m.listAll().memories.map(memory => memory.id), ["known"])
    }
  })
}
await test("organize keeps the raw batch when neither summary nor source is usable", async m => {
  const messages = Array.from({length: 45}, (_, index) => ({role: index % 2 ? "assistant" : "user",
    content: index % 2 ? "我喜欢滑雪。" : "假如我喜欢潜水呢？", ts: 1700000100000 + index}))
  const ok = await m.summarizeIfNeeded(messages, async () => '用户喜欢滑雪。\n===MEM===\n{"items":[]}')
  assert.equal(ok, false)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listAll().summaries.length, 0)
  assert.equal(m.organizeProgress(messages).pending, 25)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})
for (const fallback of [false, true]) for (const legacy of [false, true]) {
  await test(`summary evidence time excludes later jokes: fallback=${fallback}, legacy=${legacy}`, async m => {
    const known = item("shanghai", "我住在上海", {type: "fact", sourceTs: 200})
    seed([known])
    const messages = Array.from({length: 45}, (_, i) => ({role: i % 2 ? "assistant" : "user",
      content: i === 0 ? "我住在北京" : i === 2 ? "我住在北京，开玩笑的" : `闲聊${i}`,
      ts: i === 0 ? 100 : 300 + i, ...(legacy ? {} : {id: `message-${i}`, utcOffsetMinutes: 480})}))
    const result = fallback ? '[1] 用户住在北京。\n记忆要点：\n- 我住在北京' : '[1] 用户住在北京。\n===MEM===\n' +
      JSON.stringify({topic: "住址", items: [{content: "我住在北京", type: "fact", importance: .9}]})
    await m.summarizeIfNeeded(messages, async () => result)
    await m.flushMemoryPersist(); m.reloadMemory()
    const beijing = m.listAll(true).memories.find(x => x.content === "我住在北京")
    assert.ok(beijing); assert.equal(beijing.sourceTs, 100)
    assert.ok(beijing.invalidAt); assert.ok(!m.listAll(true).memories.find(x => x.id === known.id).invalidAt)
    assert.deepEqual(beijing.sourceMessages ?? [], legacy ? [] : [{id: "message-0", ts: 100, utcOffsetMinutes: 480}])
  })
}
await test("generated touch descriptions are not user fact sources", async m => {
  const source = {role: "user", content: "我叫小明", id: "touch", ts: Date.now(), origin: "touch"}
  await m.extractMemoriesSmart(source.content, async () => {throw Error("must not run")}, [], source)
  assert.equal(m.listAll().memories.length, 0)
})
console.log(`V3.6.3: ${passed} passed, ${failed} failed (synthetic bridge; no device/quality claim)`)
process.exitCode = failed ? 1 : 0

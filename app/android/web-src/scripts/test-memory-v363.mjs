import assert from "node:assert/strict"
import {mkdtempSync, readFileSync, readdirSync} from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {setImmediate} from "node:timers/promises"

const root = path.resolve(import.meta.dirname, "..")
const output = mkdtempSync(path.join(root, "tmp-memcheck/_v363-"))
const pkg = readdirSync(path.join(root, "node_modules/.pnpm")).find(x => x.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(root, "node_modules/.pnpm", pkg, "node_modules/esbuild/lib/main.js")))
await build({stdin: {contents: 'export * from "./src/services/memory/index"; export * from "./src/services/memory/context"; export * from "./src/services/memory/core"; export * from "./src/services/memory/evidence"; export * from "./src/services/memory/lifecycle"; export * from "./src/services/memory/profile"; export * from "./src/services/memory/goals"; export * from "./src/services/chat"; export * from "./src/services/chat/memoryWork"; export * from "./src/services/chat/organizeHistory";', resolveDir: root},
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

const atMidnight = async run => {
  const previous = Date.now
  let now = Date.parse("2026-12-13T23:57:00+08:00")
  Date.now = () => now
  const user = (content, id, delta = 0) => ({role: "user", id, ts: now + delta, utcOffsetMinutes: 480, content})
  try {await run(user, ms => {now += ms})} finally {Date.now = previous}
}

for (const explicit of [false, true]) await test("overnight correction respects the user's time scope, explicit=" + explicit,
  m => atMidnight(async (user, tick) => {
    tick(-3 * 86400000) // Thursday, in the source timezone.
    const old = user("我这周不想去游泳。", "week", -2000)
    const change = user(explicit ? "我今天想去游泳了。" : "我改变主意了，我还是想去游泳了。", "change", -1000)
    const q = "聊聊游泳吧"
    const ask = () => user(q, "ask")
    const sent = rows => m.memoryChatOptions(m.selectRecall(q, rows), [...rows, ask()], false)
      .prepareMessages().map(row => row.content).join("\n")
    const check = text => {
      if (explicit) {
        assert.match(text, /这周不想去游泳/)
        assert.doesNotMatch(text, /今天想去游泳/)
      } else {
        assert.doesNotMatch(text, /不想去游泳/)
        assert.match(text, /还是想去游泳/)
      }
    }
    const rows = [old, change]
    assert.doesNotMatch(sent(rows), /这周不想去游泳/)
    tick(180000)
    check(sent(rows))
    m.addMemoriesFromText(old.content, old)
    const queued = m.selectRecall(q)
    check(sent(rows))
    m.addMemoriesFromText(change.content, change)
    await m.flushMemoryPersist()
    m.__resetMemorySessionForTest()
    m.reloadMemory()
    check(m.recallForQuery(q))
    check(m.openingMemoryBlock(q))
    if (!explicit) assert.doesNotMatch(m.materializeRecall(queued).text, /不想去游泳/)
    let inspected
    await m.selectRecallSmart(q, async prompt => {inspected = prompt; return "[]"})
    check(inspected)
    tick(3 * 86400000)
    assert.doesNotMatch(m.recallForQuery(q), /游泳/)
  }))

await test("budgeted recall uses the original window even when only the correction is stored", m => atMidnight(async (user, tick) => {
  tick(-3 * 86400000)
  const old = user("我这周不想去游泳。", "week", -2000)
  const change = user("我还是想去游泳了。", "later", -1000)
  m.addMemoriesFromText(change.content, change)
  await m.flushMemoryPersist()
  tick(180000)
  const turns = [old, change, ...Array.from({length:6}, (_, i) => user("闲聊", "extra-" + i))]
  const query = "聊聊游泳吧"
  const local = await m.selectRecallWithinBudget(query, null, 500, undefined, turns)
  assert.ok(local.ranked.some(r => r.item.content.includes("还是想去游泳")))
  let inspected
  await m.selectRecallWithinBudget(query, async prompt => {inspected = prompt; return "[]"}, 500, undefined, turns)
  assert.match(inspected, /还是想去游泳/)
  assert.doesNotMatch(inspected, /不想去游泳|闲聊/)
}))

await test("a revised journal turn can invalidate a queued wish without sending either version of the edit", m => atMidnight(async user => {
  const first = user("我这周不想去游泳。", "week", -2000)
  const original = user("我喜欢喝红茶。", "edited", -1000)
  const ask = user("聊聊游泳吧", "ask")
  m.addMemoriesFromText(first.content, first)
  const request = m.memoryChatOptions(m.selectRecall(ask.content), [first, original, ask], false)
  assert.ok(m.acceptChatMessage({...original, content: "我还是想去游泳了。", revision: 1}))
  const sent = request.prepareMessages()
  assert.equal(sent.at(-1), ask)
  assert.doesNotMatch(JSON.stringify(sent), /不想去游泳|还是想去游泳|喝红茶/)
}))

await test("T30-A undated change without a prior deadline expires at source midnight and retains the lasting plan", m => atMidnight(async (user, tick) => {
  const earlier = Date.now() - 86400000
  const plan = item("cat-plan", "我不想养猫了", {createdAt: earlier, updatedAt: earlier})
  seed([plan])
  m.reloadMemory()
  const wish = user("我又想养猫了。", "cat-wish")
  assert.equal(m.addMemoriesFromText(wish.content, wish), 1)
  const queued = m.selectRecall("养猫")
  assert.match(m.materializeRecall(queued).text, /我又想养猫了/)
  await m.flushMemoryPersist()
  m.__resetMemorySessionForTest()
  m.reloadMemory()
  const planRetained = () => {
    const active = m.listAll().memories.find(row => row.id === plan.id)
    assert.equal(active?.content, plan.content)
    assert.ok(!active.invalidAt && !active.fadedAt)
  }
  planRetained()
  tick(179999) // 23:59:59.999 in the original +08:00 timezone.
  assert.match(m.materializeRecall(queued).text, /我又想养猫了/)
  tick(1)
  assert.doesNotMatch(m.materializeRecall(queued).text, /我又想养猫了/)
  const current = m.recallForQuery("养猫")
  assert.doesNotMatch(current, /我又想养猫了/)
  assert.match(current, /我不想养猫了/)
  planRetained()
}))

await test("an undated correction follows the previous absolute deadline without restarting it", m => atMidnight(async (user, tick) => {
  const q = "遛狗"
  const earlier = user("我最近不想遛狗。", "earlier", -6 * 86400000)
  const changed = user("我还是想遛狗了。", "changed", -100)
  const rows = [earlier, changed]
  const records = [...rows, ...Array.from({length:20}, (_, i) => m.createChatMessage("assistant", "最近的对话", Date.now() + i))]
  assert.ok(await m.summarizeIfNeeded(records, async () => JSON.stringify({summary:[
    {refs:[1], text:"用户近期不打算遛狗。"}, {refs:[2], text:"用户后来决定遛狗。"}], items:[]}), true, true))
  await m.flushMemoryPersist()
  m.reloadMemory()
  tick(180000)
  assert.match(m.summaryBlock(), /后来决定遛狗/)
  assert.doesNotMatch(m.summaryBlock(), /不打算遛狗/)
  assert.match(m.recallForQuery(q), /还是想遛狗/)
  tick(86400000 - 180000)
  assert.doesNotMatch(m.summaryBlock() + m.recallForQuery(q), /遛狗/)
}))

await test("a rolling deadline reached before midnight cannot reactivate a last-minute correction", m => atMidnight(async (user, tick) => {
  tick(-12 * 3600000)
  const rows = [user("我最近不想爬山。", "week", -7 * 86400000 + 30000), user("我还是想爬山了。", "later")]
  for (const row of rows) m.addMemoriesFromText(row.content, row)
  assert.match(m.recallForQuery("爬山"), /还是想爬山/)
  tick(30000)
  assert.deepEqual(m.prepareChatMemory(m.selectRecall("爬山"), rows, [], undefined, false, false).history, [])
  assert.doesNotMatch(m.recallForQuery("爬山"), /爬山/)
}))

await test("summary-only citations retain an undated correction after the chat prefix is gone", m => atMidnight(async (user, tick) => {
  tick(-3 * 86400000)
  const history = [user("我这周不想去游泳。", "week", -100), user("我还是想去游泳。", "later"),
    ...Array.from({length:20}, (_, i) => m.createChatMessage("assistant", "接着聊", Date.now() + i))]
  assert.ok(await m.summarizeIfNeeded(history, async () => "[1] 用户这周不想去游泳。\n[2] 用户后来想去游泳。",
    false, true))
  await m.flushMemoryPersist()
  m.__resetMemorySessionForTest()
  m.reloadMemory()
  assert.equal(m.listAll().memories.length, 0)
  tick(180000)
  assert.match(m.summaryBlock(), /后来想去游泳/)
  assert.doesNotMatch(m.summaryBlock(), /不想去游泳/)
  tick(3 * 86400000)
  assert.doesNotMatch(m.summaryBlock(), /游泳/)
}))

await test("fatigue expires without removing an independent colloquial preference or reversing its polarity", m => atMidnight(async (user, tick) => {
  const source = user("我今天很累。我不喜欢吃青椒呀。我喜欢《走呀》。", "mixed")
  const history = [source, ...Array.from({length:20}, (_, i) => m.createChatMessage("assistant", "接着聊", Date.now() + i))]
  const text = "用户今天很累。用户不喜欢吃青椒。用户喜欢吃青椒。用户喜欢《走》。用户喜欢《走呀》。"
  assert.ok(await m.summarizeIfNeeded(history, async () => JSON.stringify({summary:[{refs:[1], text}], items:[]}), true, true))
  await m.flushMemoryPersist()
  m.reloadMemory()
  assert.match(m.summaryBlock(), /今天很累/)
  tick(180000)
  assert.match(m.summaryBlock(), /不喜欢吃青椒/)
  assert.match(m.summaryBlock(), /喜欢《走呀》/)
  assert.doesNotMatch(m.summaryBlock(), /今天很累|用户喜欢吃青椒|喜欢《走》/)
  for (const state of ["很累", "有点累", "好累", "累了", "很想散步"]) {
    const rows = [{...source, content: "我今天" + state + "。"}]
    assert.deepEqual(m.prepareChatMemory(m.selectRecall("近况"), rows, [], undefined, false, false).history, [], state)
  }
}))

await test("a paraphrased preference must preserve polarity, object and speaker to outlive a mixed citation", m => atMidnight(async (user, tick) => {
  const source = user("我今天不想喝咖啡。我喜欢练字。我不喜欢香菜。", "mixed")
  const history = [source, ...Array.from({length:20}, (_, i) => m.createChatMessage("assistant", "接着聊", Date.now() + i))]
  const text = "用户今天不想喝咖啡。用户平时喜欢练字。主人平常不喜欢香菜。用户喜欢香菜。朋友喜欢练字。用户喜欢练字帖。"
  assert.ok(await m.summarizeIfNeeded(history, async () => JSON.stringify({summary:[{refs:[1], text}], items:[]}), true, true))
  await m.flushMemoryPersist()
  m.reloadMemory()
  tick(180000)
  assert.match(m.summaryBlock(), /用户平时喜欢练字/)
  assert.match(m.summaryBlock(), /主人平常不喜欢香菜/)
  assert.doesNotMatch(m.summaryBlock(), /咖啡|用户喜欢香菜|朋友|字帖/)
  assert.equal(m.listAll().summaries[0].content, text)
}))

await test("a change of mind applies to pending requests, recent turns, smart candidates and opening", m => atMidnight(async (user, tick) => {
  const q = "聊聊咖啡"
  const save = async row => {m.addMemoriesFromText(row.content, row); await m.flushMemoryPersist()}
  const before = user("我今天不想喝咖啡。", "before")
  await save(user("我喜欢咖啡。", "taste", -100))
  await save(before)
  const queued = m.selectRecall(q)
  assert.match(m.materializeRecall(queued).text, /不想喝咖啡/)
  tick(100)
  const later = user("我今天想喝咖啡了。", "later")
  let rerank = ""
  await m.selectRecallSmart(later.content, async prompt => {rerank = prompt; return "[]"})
  assert.doesNotMatch(rerank, /我今天不想喝咖啡/)
  const system = {role: "system", content: "测试", ts: 0}
  const picture = {...later, parts: [{type: "text", text: later.content}]}
  const sent = m.memoryChatOptions(queued, [system, before, picture], false).prepareMessages()
  assert.equal(sent.at(-1), picture)
  assert.equal(sent[0], system)
  assert.doesNotMatch(JSON.stringify(sent), /不想喝咖啡/)
  for (const content of ["朋友说我今天想喝咖啡了。", "“我今天想喝咖啡了。”", "我今天想喝咖啡吗？", "我今天想喝咖啡牛奶。"]) {
    assert.match(m.materializeRecall(queued, 1800, [{...later, content}]).text, /不想喝咖啡/)
  }
  for (const extra of [{origin: "touch"}, {role: "assistant"}, {ts: Date.now() + 10}]) {
    assert.match(m.materializeRecall(queued, 1800, [{...later, ...extra}]).text, /不想喝咖啡/)
  }
  await save(later)
  m.reloadMemory()
  assert.doesNotMatch(m.materializeRecall(queued).text, /不想喝咖啡/)
  assert.doesNotMatch(m.openingMemoryBlock(q), /不想喝咖啡/)
  assert.match(m.recallForQuery(q), /想喝咖啡了/)
  let inspected
  await m.selectRecallSmart(q, async prompt => {inspected = prompt; return "[]"})
  assert.match(inspected, /想喝咖啡了/)
  assert.doesNotMatch(inspected, /不想喝咖啡/)
  tick(200)
  await save(user(before.content, "again"))
  assert.match(m.recallForQuery(q), /不想喝咖啡/)
  assert.doesNotMatch(m.recallForQuery(q), /我今天想喝咖啡了/)
  tick(180000)
  assert.doesNotMatch(m.recallForQuery(q), /今天/)
  assert.match(m.recallForQuery(q), /喜欢咖啡/)
}))

await test("same-source corrections follow clause order while distinct simultaneous claims stay uncertain", m => atMidnight(async (user, tick) => {
  const q = "出门"
  const single = user("我今天想出门。我今天不想出门。", "same")
  m.addMemoriesFromText(single.content, single)
  await m.flushMemoryPersist()
  m.reloadMemory()
  assert.match(m.recallForQuery(q), /今天不想出门/)
  assert.doesNotMatch(m.recallForQuery(q), /今天想出门/)
  const payload = [single, user(q, "ask")]
  const sent = m.memoryChatOptions(m.selectRecall(q), payload, false).prepareMessages()
  assert.doesNotMatch(JSON.stringify(sent), /今天想出门/)
  tick(100)
  for (const row of [user("我今天想出门。", "one"), user("我今天不想出门。", "two")]) {
    m.addMemoriesFromText(row.content, row)
  }
  await m.flushMemoryPersist()
  m.reloadMemory()
  assert.doesNotMatch(m.recallForQuery(q), /今天/)
}))

await test("temporary wording keeps its full scope, with no factual entry for questions or recollections", m => atMidnight(async (user, tick) => {
  for (const line of ["我今天想知道怎么做饭。", "我今天想问一下天气。", "我今天想起了童年。", "我最近想了想还是算了。"]) {
    assert.deepEqual(m.extractMemories(line), [], line)
  }
  assert.ok(m.extractMemories("我最近喜欢上喝乌龙茶。").some(it => it.content.includes("乌龙茶")))
  const row = user("这两天我不想出门。", "two-days")
  m.addMemoriesFromText(row.content, row)
  assert.match(m.recallForQuery("出门"), /这两天我不想出门/)
  tick(86400000)
  assert.match(m.recallForQuery("出门"), /这两天我不想出门/)
  tick(180000)
  assert.doesNotMatch(m.recallForQuery("出门"), /不想出门/)
}))

await test("expired context is removed from the dispatch copy only, including legacy summaries, archives and topics", m => atMidnight(async (user, tick) => {
  const source = user("我今天不想喝咖啡。我喜欢看《海，岸》。", "mixed")
  const range = {fromTs: source.ts, toTs: source.ts, fromUtcOffsetMinutes: 480, toUtcOffsetMinutes: 480, createdAt: source.ts, msgCount: 1}
  const summary = {...range, id: "old-summary", content: "用户今天不想喝咖啡。用户喜欢看《海，岸》。"}
  seed([], {summaries: [summary], meta: [{...summary, id: "meta-old", content: "〔摘要归档：旧〕主人这周不想爬山。用户喜欢画画。"}],
    blocks: [{...range, id: "coffee", topic: "今天不想喝咖啡", summary: summary.content, itemIds: []}]})
  tick(180000)
  const q = user("聊点别的吧", "q")
  const payload = [source, q]
  for (const aware of [true, false]) {
    const sent = m.memoryChatOptions(m.selectRecall(q.content), payload, aware).prepareMessages()
    assert.doesNotMatch(JSON.stringify(sent), /不想喝咖啡|不想爬山/)
    assert.match(sent.filter(x => x.role === "system").map(x => x.content).join(""), /喜欢看《海，岸》/)
    assert.match(sent.filter(x => x.role === "user").map(x => x.content).join(""), /喜欢看《海，岸》/)
  }
  assert.match(source.content, /不想喝咖啡/)
  assert.match(m.listAll().summaries[0].content, /不想喝咖啡/)
}))

await test("default history trimming and reload keep only current wishes in the final bridge payload", m => atMidnight(async (user, tick) => {
  const settings = {...m.DEFAULT_SETTINGS, baseUrl: "https://example.invalid", apiKey: "fixture", model: "fixture"}
  assert.deepEqual([settings.memoryRealtimeExtract, settings.memoryLlmExtract, settings.trimHistory], [false, true, true])
  const lines = ["我今天不想喝咖啡。", "我喜欢练字。", "我今天想喝咖啡了。", "我这周不想出门。"]
  const rows = Array.from({length: 45}, (_, i) => user(lines[i] ?? "聊天记录" + i, "row-" + i, i - 45))
  for (const row of rows) assert.ok(m.acceptChatMessage(row))
  const reply = JSON.stringify({summary: [
    {refs:[1], text:"用户婉拒了咖啡。"}, {refs:[2], text:"用户喜欢练字。"},
    {refs:[3], text:"用户又打算来杯咖啡。"}, {refs:[4], text:"用户希望留在家中。"},
  ], topic:"拒绝咖啡", items:[]})
  window.NoriChat.chat = () => window.__noriChatRes(JSON.stringify({ok:true, content:reply}))
  assert.ok(await m.organizeChatHistory(() => settings, () => true))
  m.__resetMemorySessionForTest()
  m.reloadMemory()
  const history = m.loadChat(false)
  assert.equal(history.filter(row => !row.placeholder).length, 20)
  const stored = m.listAll().summaries[0]
  assert.match(stored.content, /婉拒/)
  const ask = "聊聊咖啡和出门吧"
  const selection = m.selectRecall(ask)
  const request = async aware => {
    const input = [...m.contextHistory(history), user(ask, "ask")]
    let sent
    window.NoriChat.chat = (_url, _key, _model, json) => {
      sent = JSON.parse(json)
      window.__noriChatRes(JSON.stringify({ok:true, content:"好。"}))
    }
    assert.ok((await m.sendChat(settings.baseUrl, settings.apiKey, settings.model, input, false,
      m.memoryChatOptions(selection, input, aware))).ok)
    return JSON.stringify(sent.slice(0, -1))
  }
  const sameDay = await request(true)
  assert.doesNotMatch(sameDay, /婉拒|拒绝咖啡|不想喝咖啡/)
  assert.match(sameDay, /又打算来杯咖啡/)
  assert.match(sameDay, /留在家中/)
  tick(180000)
  for (const aware of [true, false]) {
    const after = await request(aware)
    assert.doesNotMatch(after, /咖啡|留在家中|不想出门/)
    assert.match(after, /喜欢练字/)
  }
  assert.deepEqual(m.listAll().summaries[0], stored)
}))

await test("original offset and relative wording carry through model preparation and persisted summary", async m => {
  const ts = Date.parse("2026-12-05T23:38:00Z")
  const source = {id: "late-message", role: "user", ts, utcOffsetMinutes: 330, content: "我明天要练习小提琴。"}
  const old = {...source, utcOffsetMinutes: undefined}
  const prompt = m.buildLlmExtractPrompt(source.content, [], source)
  assert.match(prompt, /2026-12-06 05:08（UTC\+05:30）/)
  assert.match(prompt, /保留“明天”/)
  assert.match(m.buildLlmExtractPrompt(old.content, [], old), /2026-12-05 23:38（UTC\+00:00，原时区未记录）/)
  const history = [source, ...Array.from({length: 20}, (_, i) => ({role: "assistant", ts: ts + i + 1, content: "近期聊天"}))]
  assert.equal(await m.summarizeIfNeeded(history, async sent => {
    assert.match(sent, /2026-12-06 05:08（UTC\+05:30）/)
    return '[1] 用户打算明天练习小提琴。\n===MEM===\n{"items":[]}'
  }, true, true), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listAll().summaries[0].fromUtcOffsetMinutes, 330)
  assert.match(m.summaryBlock(true), /2026-12-06 05:08（UTC\+05:30）/)
})

await test("a partial organize retry requests only the missing result after reload", async m => {
  const source = {id: "garden-source", role: "user", ts: Date.now(), content: "我喜欢种花。"}
  const history = [source, ...Array.from({length: 20}, (_, i) => ({role: "assistant", ts: source.ts + i + 1, content: "近期聊天"}))]
  const text = "[1] 用户说种花是自己的爱好。"
  assert.equal(await m.summarizeIfNeeded(history, async () => text, true, true), false)
  await m.flushMemoryPersist(); m.reloadMemory()
  const [summary] = m.listAll().summaries
  assert.equal(m.safeTrimDrop(history.length), 0)
  assert.equal(await m.summarizeIfNeeded(history, async prompt => {
    assert.match(prompt, /只整理长期记忆/)
    assert.doesNotMatch(prompt, /先写历史总结/)
    return JSON.stringify({items: [{content: "我喜欢种花", type: "preference", importance: .9}]})
  }, true, true), true)
  assert.deepEqual(m.listAll().summaries, [summary])
  assert.deepEqual(m.listAll().memories.map(item => item.content), ["我喜欢种花"])
  assert.equal(m.safeTrimDrop(history.length), 1)
})

await test("a valid memory result is not sent again when only the summary needs repair", async m => {
  const source = {id: "reading-source", role: "user", ts: Date.now(), content: "我喜欢阅读科幻小说。"}
  const history = [source, ...Array.from({length: 20}, (_, i) => ({role: "assistant", ts: source.ts + i + 1, content: "近期聊天"}))]
  const invalid = '[99] 聊到读书。\n===MEM===\n{"items":[{"content":"我喜欢阅读科幻小说","type":"preference","importance":0.9}]}'
  assert.equal(await m.summarizeIfNeeded(history, async () => invalid, true, true), false)
  await m.flushMemoryPersist(); m.reloadMemory()
  const [saved] = m.listAll().memories
  assert.equal(saved.content, "我喜欢阅读科幻小说")
  assert.equal(await m.summarizeIfNeeded(history, async prompt => {
    assert.match(prompt, /只重新撰写这段对话的历史总结/)
    assert.doesNotMatch(prompt, /===MEM===/)
    return "[1] 用户喜欢阅读科幻小说。"
  }, true, true), true)
  assert.deepEqual(m.listAll().memories, [saved])
})

await test("food recall preserves a change of favorite and isolates category, direction and owner", async m => {
  m.addMemoriesFromText("记住，我最喜欢吃抹茶千层蛋糕")
  m.addMemoriesFromText("记住，我特别讨厌香菜")
  m.addMemoriesFromText("我喜欢吃草莓蛋糕")
  m.addMemoriesFromText("我现在不喜欢抹茶千层了，最喜欢吃提拉米苏")
  await m.flushMemoryPersist()
  m.reloadMemory()
  const sent = q => m.memoryChatOptions(m.selectRecall(q), [{role: "user", content: q}], false)
    .prepareMessages().slice(0, -1).map(row => row.content).join("\n")
  const dessert = sent("我最喜欢吃什么甜品？")
  assert.match(dessert, /最喜欢吃提拉米苏/)
  assert.doesNotMatch(dessert, /香菜|抹茶|草莓/)
  assert.match(sent("我喜欢吃什么甜点？"), /草莓蛋糕/)
  assert.match(sent("有什么菜是我不喜欢吃的？"), /香菜/)
  assert.doesNotMatch(sent("我喜欢吃什么菜？"), /香菜|蛋糕|提拉米苏/)
  assert.match(sent("我还喜欢抹茶千层蛋糕吗？"), /不喜欢抹茶千层/)
  assert.ok(m.listInvalidMemories().some(row => row.content.includes("抹茶千层蛋糕")))
})

await test("2.5.3 rule duplicates need the user's paired correction before either old like is retired", async m => {
  const ts = Date.now() - 10000
  const legacy = (id, content, offset) => item(id, content, {sourceKind: "rule", sourceTs: ts + offset, createdAt: ts + offset})
  const rows = [legacy("old", "我最喜欢吃抹茶千层蛋糕", 0), legacy("copy", "喜欢吃抹茶千层蛋糕", 0),
    legacy("next", "喜欢吃提拉米苏", 2001), legacy("also", "喜欢吃抹茶布丁", 50),
    item("other", "我妈妈喜欢吃芒果蛋糕"), item("faded", "喜欢吃牛奶布丁", {fadedAt: ts})]
  const content = "我现在不喜欢抹茶千层了，最喜欢吃提拉米苏"
  seed(rows)
  for (const turn of [null, {role: "assistant"}, {role: "user", origin: "touch"}, {role: "user", revision: 1}]) {
    files.set("chat.json", JSON.stringify(turn ? [{...turn, ts: ts + 2000, content}] : []))
    m.reloadMemory()
    assert.equal(m.listInvalidMemories().length, 0)
  }
  files.set("chat.json", JSON.stringify([{role: "user", ts: ts + 2000, content}]))
  m.reloadMemory()
  await m.flushMemoryPersist()
  files.delete("chat.json")
  m.reloadMemory()
  assert.deepEqual(m.listInvalidMemories().map(row => row.id).sort(), ["copy", "old"])
  const favorite = m.recallForQuery("我最喜欢吃什么甜品？")
  assert.match(favorite, /最喜欢吃提拉米苏/)
  assert.doesNotMatch(favorite, /抹茶/)
  const q = "我喜欢吃什么甜品？"
  const dessert = m.recallForQuery(q)
  assert.match(dessert, /提拉米苏/)
  assert.match(dessert, /抹茶布丁/)
  assert.doesNotMatch(dessert, /千层|芒果|牛奶/)
  assert.doesNotMatch(m.recallForQuery("抹茶千层蛋糕"), /喜欢吃抹茶千层蛋糕/)
  let inspected = ""
  await m.selectRecallSmart(q, async prompt => { inspected = prompt; return "[]" })
  assert.match(inspected, /提拉米苏/)
  assert.doesNotMatch(inspected, /抹茶千层|牛奶布丁|芒果蛋糕/)
})

await test("a legacy favorite-film correction accepts genuinely new evidence and keeps ordinary likes", async m => {
  const ts = Date.now() - 10000
  const a = "我最喜欢的电影是星际穿越"
  const b = "我最喜欢的电影是《天堂电影院》"
  assert.deepEqual(m.extractMemories(a).map(memory => memory.content), [a])
  const sameTime = [item("tie-a", a, {sourceKind: "manual", sourceTs: ts}), item("tie-b", b, {sourceKind: "manual", sourceTs: ts})]
  assert.deepEqual(m.deriveProfile(sameTime, []), [])
  seed([
    item("a", a, {sourceTs: ts, sourceMessages: [{id: "earlier", ts}]}),
    item("b", b, {sourceTs: ts + 1, sourceMessages: [{id: "replacement", ts: ts + 1}]}),
    item("also", "我喜欢《星际穿越》", {sourceTs: ts + 2}),
    item("cat", "我喜欢猫"),
    item("dog", "我喜欢狗"),
  ])
  const active = () => m.listAll().memories.filter(memory => !memory.invalidAt).map(memory => memory.content)
  assert.deepEqual(new Set(active()), new Set([b, "我喜欢《星际穿越》", "我喜欢猫", "我喜欢狗"]))
  assert.equal(m.addMemoriesFromText(a, {role: "user", id: "earlier", ts, content: a}), 0)
  assert.equal(m.addMemoriesFromText(a, {role: "user", id: "reaffirmed", ts: ts + 4, content: a}), 1)
  assert.deepEqual(new Set(active()), new Set([a, "我喜欢《星际穿越》", "我喜欢猫", "我喜欢狗"]))
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listInvalidMemories().length, 2)
})

await test("accepted memory work recovers without a reply and runs each completed purpose once", async m => {
  const settings = {memoryRealtimeExtract: true, memoryLlmExtract: false}
  const source = m.createChatMessage("user", "我喜欢爵士乐")
  m.prepareChatMemoryWork(source, source.content, settings)
  assert.ok(m.acceptChatMessage(source))
  assert.deepEqual(m.loadChat().map(message => message.memoryWork.pending), [["extract"]])
  let feedback = 0
  const resume = () => m.resumeChatMemoryWork(() => settings, () => {feedback++})
  await resume(); await resume()
  assert.equal(feedback, 1)
  assert.deepEqual(m.listAll().memories.map(memory => memory.content), ["喜欢爵士乐"])
  assert.deepEqual(m.loadChat().map(message => [message.id, message.memoryWork.pending]), [[source.id, []]])
})

const workSettings = () => ({baseUrl: "https://example.invalid", apiKey: "fixture", model: "fixture",
  memoryRealtimeExtract: true, memoryLlmExtract: true, trimHistory: false})

const holdChat = async m => {
  const cfg = workSettings()
  const first = m.sendChat(cfg.baseUrl, cfg.apiKey, cfg.model, [m.createChatMessage("user", "hold")])
  await setImmediate()
  const release = window.__noriChatRes
  assert.equal(typeof release, "function")
  return async () => {
    release(JSON.stringify({ok: true, content: "ok"}))
    assert.ok((await first).ok)
  }
}

await test("recovered extract and goal prompts keep only the independent fact after restoring a pre-deletion backup", async m => {
  const old = m.createChatMessage("user", "我住杭州，也喜欢爵士乐。", Date.now() - 1000)
  assert.ok(m.acceptChatMessage(old))
  assert.equal(m.addMemoriesFromText(old.content, old), 2)
  assert.ok(m.addGoal("复习日语"))
  await m.flushMemoryPersist()
  const home = m.listAll().memories.find(x => x.content === "我住在杭州")
  assert.ok(m.backupMemoryNow())
  assert.ok(m.deleteMemory(home.id))
  await m.flushMemoryPersist()
  assert.ok(m.restoreMemoryBackup())
  await m.flushMemoryPersist()
  m.__resetMemorySessionForTest()
  const current = m.createChatMessage("user", "复习日语完成了")
  m.prepareChatMemoryWork(current, current.content, workSettings())
  assert.ok(m.acceptChatMessage(current))
  const sent = []
  window.NoriChat.memoryDispatchToken = () => "reviewed"
  window.NoriChat.chatRequest = (id, base, key, model, json) => {
    sent.push({prompt: JSON.parse(json)[0].content})
    window.__noriChatRes(JSON.stringify({requestId: id, ok: true, content: "{}"}))
  }
  window.NoriChat.chatRequestWithMemory = (id, base, key, model, json, thinking, token) => {
    sent.push({prompt: JSON.parse(json)[0].content, token})
    window.__noriChatRes(JSON.stringify({requestId: id, ok: true, content: '{"done":[],"facts":[]}'}))
  }
  await m.resumeChatMemoryWork(workSettings, () => {})
  assert.deepEqual(sent.map(x => x.prompt.includes("目标清单")), [false, true])
  for (const {prompt, token} of sent) {
    assert.doesNotMatch(prompt, /我住杭州/)
    assert.match(prompt, /主人: 我喜欢爵士乐。/)
    assert.equal(token, "reviewed")
  }
  assert.equal(m.loadChat()[0].content, old.content)
  assert.deepEqual(m.loadChat()[1].memoryWork.pending, [])
})

for (const target of ["source", "recent", "goal"]) await test(`queued memory work rechecks a deleted ${target} and releases its lease`, async m => {
  const old = m.createChatMessage("user", "我住杭州", Date.now() - 1000)
  const current = m.createChatMessage("user", target === "source" ? "我住杭州" : "复习日语完成了")
  const settings = {...workSettings(), memoryRealtimeExtract: target !== "goal"}
  if (target === "recent") assert.ok(m.acceptChatMessage(old))
  if (target === "goal") assert.ok(m.addGoal("复习日语"))
  else {
    const evidence = target === "source" ? current : old
    assert.equal(m.addMemoriesFromText(evidence.content, evidence), 1)
  }
  await m.flushMemoryPersist()
  m.prepareChatMemoryWork(current, current.content, settings)
  assert.ok(m.acceptChatMessage(current))
  const sent = []
  window.NoriChat.chat = (base, key, model, raw) => {
    const text = JSON.parse(raw)[0].content
    if (text === "hold") return
    sent.push(text)
    window.__noriChatRes(JSON.stringify({ok: true, content: "{}"}))
  }
  const release = await holdChat(m)
  const resume = () => m.resumeChatMemoryWork(() => settings, () => {})
  const work = resume()
  await setImmediate()
  assert.ok(m.loadChat().at(-1).memoryWork.lease)
  assert.ok(m.deleteMemory(m.listAll().memories[0].id))
  await m.flushMemoryPersist()
  await release()
  await work
  assert.equal(m.loadChat().at(-1).memoryWork.lease, undefined)
  await resume()
  assert.deepEqual(m.loadChat().at(-1).memoryWork.pending, [])
  assert.equal(sent.length, target === "recent" ? 1 : 0)
  assert.ok(sent.every(text => !text.includes("我住杭州")))
  assert.equal(m.loadChat().at(-1).content, current.content)
})

await test("a competing window finishing extract before the lease leaves only goal work", async m => {
  assert.ok(m.addGoal("复习日语"))
  await m.flushMemoryPersist()
  const source = m.createChatMessage("user", "复习日语完成了")
  m.prepareChatMemoryWork(source, source.content, workSettings())
  assert.ok(m.acceptChatMessage(source))
  const original = window.NoriChat.writeFileIfUnchanged
  let race = true
  window.NoriChat.writeFileIfUnchanged = function(name, old, next) {
    if (race && name === "chat.json") {
      race = false
      const latest = JSON.parse(old)
      latest.msgs[0].memoryWork.pending = ["goal"]
      files.set(name, JSON.stringify(latest))
      return "conflict"
    }
    return original.call(this, name, old, next)
  }
  const sent = []
  window.NoriChat.chat = (base, key, model, json) => {
    sent.push(JSON.parse(json)[0].content)
    window.__noriChatRes(JSON.stringify({ok: true, content: '{"done":[]}'}))
  }
  await m.resumeChatMemoryWork(workSettings, () => {})
  assert.equal(race, false)
  assert.deepEqual(sent.map(text => text.includes("目标清单")), [true])
  assert.deepEqual(m.loadChat()[0].memoryWork.pending, [])
})

await test("a decision queued with a deleted candidate is no longer eligible for dispatch", async m => {
  seed([item("walk", "我喜欢在公园散步")])
  const checks = []
  await m.applyLlmMemoryDecision([item("f", "我喜欢在公园散步")], async (prompt, available) => {
    checks.push(prompt.includes("我喜欢在公园散步"), available())
    m.deleteMemory("walk")
    checks.push(available())
    return "[]"
  })
  assert.deepEqual(checks, [true, true, false])
})

await test("automatic organization drops stale known facts outside the summary source range", async m => {
  seed([item("home", "我住在杭州", {type: "fact"})])
  const messages = Array.from({length: 45}, (_, i) => m.createChatMessage("user", "我喜欢种花。", 1000 + i))
  files.set("chat.json", JSON.stringify(messages))
  const sent = []
  window.NoriChat.chat = (base, key, model, json) => {
    const text = JSON.parse(json)[0].content
    if (text === "hold") return
    sent.push(text)
    window.__noriChatRes(JSON.stringify({ok: true, content: "[1] 用户喜欢种花。\n===MEM===\n{\"items\":[]}"}))
  }
  const release = await holdChat(m)
  const organize = () => m.organizeChatHistory(workSettings, () => true)
  const pending = organize()
  await setImmediate()
  assert.ok(m.deleteMemory("home"))
  await m.flushMemoryPersist()
  await release()
  await pending
  assert.equal(sent.length, 0)
  await organize()
  assert.equal(sent.length, 1)
  assert.doesNotMatch(sent[0], /我住在杭州/)
})

await test("automatic organization rechecks a mutable setting while queued and can resume with summary only", async m => {
  const ts = Date.now() - 5000
  const messages = Array.from({length: 45}, (_, i) => m.createChatMessage(i % 2 ? "assistant" : "user",
    i ? "后续聊天" : "我喜欢种花。", ts + i))
  files.set("chat.json", JSON.stringify(messages))
  const live = workSettings()
  const prompts = []
  window.NoriChat.chat = (base, key, model, json) => {
    const sent = JSON.parse(json)[0].content
    if (sent === "hold") return
    prompts.push(sent)
    window.__noriChatRes(JSON.stringify({ok: true, content: "[1] 用户谈到种植花卉是自己的兴趣。"}))
  }
  const release = await holdChat(m)
  const organize = () => m.organizeChatHistory(() => live, () => true)
  const pending = organize()
  await setImmediate()
  live.memoryLlmExtract = false
  await release()
  await pending
  assert.equal(prompts.length, 0)
  await organize()
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(prompts[0], /===MEM===/)
  assert.equal(m.listAll().summaries.length, 1)
  assert.equal(m.readChatTrimmedCount(), 0)
  assert.equal(m.loadChat()[0].id, messages[0].id)
})

await test("trim commits an exact prefix, preserves a same-time neighbor and journals the cursor", async m => {
  const ts = Date.now()
  const first = m.createChatMessage("user", "同一时刻", ts)
  const next = m.createChatMessage("user", first.content, ts)
  const live = [first, next, ...Array.from({length: 19}, (_, i) => m.createChatMessage("assistant", "近期聊天", ts + i + 1))]
  for (const message of live) assert.ok(m.acceptChatMessage(message))
  seed([], {summarizedMsgCount: 1}); m.reloadMemory()
  assert.equal(m.trimOrganizedChat(live, () => false), false)
  assert.equal(m.readChatTrimmedCount(), 0)
  window.NoriChat.writeFileIfUnchanged = function(name, old, data) {
    return name === "chat.json" ? "err:test" : bridge.writeFileIfUnchanged.call(this, name, old, data)
  }
  assert.equal(m.trimOrganizedChat(live, () => true), false)
  assert.equal(m.readChatTrimmedCount(), 0)
  assert.equal(m.loadChat()[0].id, first.id)
  window.NoriChat.writeFileIfUnchanged = bridge.writeFileIfUnchanged
  assert.equal(m.trimOrganizedChat(live, () => true), true)
  assert.equal(m.trimOrganizedChat(live, () => true), false)
  m.__resetChatCutoffForTest()
  assert.equal(m.readChatTrimmedCount(), 1)
  assert.equal(m.safeTrimDrop(live.length), 0)
  m.persistChat(live); assert.ok(m.flushChatPersist())
  const retained = m.loadChat()
  assert.equal(retained[0].role, "system")
  assert.equal(retained[1].id, next.id)
  assert.equal(retained.some(message => message.id === first.id), false)
})

await test("a trim retry buffers the shorter revised message after the first chat commit failed", async m => {
  const ts = Date.now() - 10000
  const old = m.createChatMessage("user", "我昨天在杭州待了很长时间，现在回来了。", ts)
  const history = [old, ...Array.from({length: 20}, (_, i) => m.createChatMessage("assistant", "近期聊天", ts + i + 1))]
  files.set("chat.json", JSON.stringify(history))
  seed([], {summarizedMsgCount: 1})
  m.reloadMemory()
  const buffered = () => JSON.parse(files.get("nori-diary-src.json")).find(e => e.id === old.id)
  window.NoriChat.writeFileIfUnchanged = function(name, raw, next) {
    return name === "chat.json" ? "err:test" : bridge.writeFileIfUnchanged.call(this, name, raw, next)
  }
  assert.equal(m.trimOrganizedChat(history, () => true), false)
  assert.equal(buffered().content, old.content)
  window.NoriChat.writeFileIfUnchanged = bridge.writeFileIfUnchanged
  const edit = {...old, content: "已经回家。", revision: 1}
  assert.ok(m.acceptChatMessage(edit))
  const latest = m.loadChat(false)
  assert.equal(latest[0].content, edit.content)
  assert.ok(m.trimOrganizedChat(latest, () => true))
  assert.equal(m.readChatTrimmedCount(), 1)
  assert.equal(buffered().content, edit.content)
  assert.equal(buffered().revision, 1)
})

await test("same-ID explicit edits outrank old longer streaming snapshots", async m => {
  const message = m.createChatMessage("assistant", "一段更长的旧回复")
  assert.ok(m.acceptChatMessage(message))
  m.persistChat([{...message, revision: 1, content: "更正"}])
  assert.ok(m.flushChatPersist())
  m.persistChat([message])
  assert.ok(m.flushChatPersist())
  assert.equal(m.loadChat()[0].content, "更正")
})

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

await test("organized experiences survive trimming and restart with only their verified source clause", async m => {
  const ts = Date.now() - 10000
  const clause = "我和你一起解决了时区问题"
  const source = m.createChatMessage("user", `终于，${clause}。还有别的事情。`, ts)
  const history = [source, ...Array.from({length: 44}, (_, i) => m.createChatMessage("assistant", "近期聊天", ts + i + 1))]
  files.set("chat.json", JSON.stringify(history))
  assert.ok(await m.summarizeIfNeeded(history, async () => '[1] 用户和 Nori 一起解决了时区问题。\n===MEM===\n{"items":[]}', true, false))
  await m.flushMemoryPersist()
  const [entry] = m.memoryProfileEntries(history)
  assert.equal(entry.scope, "experience")
  assert.equal(entry.source.content, source.content)
  assert.equal(m.memoryProfileEntries([]).length, 0)
  assert.ok(m.trimOrganizedChat(history, () => true))
  assert.doesNotMatch(files.get("chat.json"), /时区问题|还有别的事情/)
  files.delete("nori-diary-src.json")
  const reader = await import(`${pathToFileURL(path.join(output, "test.mjs"))}?archive-${seq++}`)
  const retained = reader.loadChat(false)
  const entries = () => reader.memoryProfileEntries(retained)
  assert.deepEqual(entries()[0].source, {id: source.id, ts, role: "user", content: clause, archived: true})
  assert.ok(reader.acceptChatMessage(reader.createChatMessage("user", "聊点别的吧。")))
  const journal = files.get("chat.json")
  assert.equal(entries()[0].source.content, clause)
  files.set("chat.json", JSON.stringify({...JSON.parse(journal), trimmedExperiences: undefined}))
  assert.deepEqual(entries(), [])
  files.set("chat.json", journal)
  assert.equal(reader.chatProfileBlock("你怎么看我？", retained, [], []), "")
  for (const change of [{origin: "touch"}, {role: "assistant"}, {ts: ts + 1}, {revision: 1},
    {content: clause}, {content: "我和朋友一起解决了时区问题。"}]) {
    assert.deepEqual(reader.memoryProfileEntries([{...source, ...change}]), [])
  }
  const [evidence] = entry.memory.sourceMessages
  for (const change of [{ranges: []}, {textVersion: "conflict"}, {revision: 1}, {id: "other"}, {ts: ts + 1}]) {
    assert.deepEqual(reader.memoryProfileEntries(retained, [{...entry.memory, sourceMessages: [{...evidence, ...change}]}]), [])
  }
  assert.ok(reader.backupMemoryNow())
  assert.ok(reader.deleteMemory(entry.memory.id))
  await reader.flushMemoryPersist()
  assert.deepEqual(entries(), [])
  assert.ok(reader.restoreMemoryBackup())
  await reader.flushMemoryPersist()
  assert.deepEqual(entries(), [])
  reader.__resetMemorySessionForTest()
})

await test("clearing memory hides archived experiences from an already open panel", async m => {
  const source = m.createChatMessage("user", "咱俩一起解决了时区问题。", Date.now() - 10000)
  const history = [source, ...Array.from({length: 20}, (_, i) => m.createChatMessage("assistant", "近期聊天", source.ts + i + 1))]
  files.set("chat.json", JSON.stringify(history))
  seed([], {summarizedMsgCount: 1})
  m.reloadMemory()
  m.addMemoriesFromText(source.content, source)
  await m.flushMemoryPersist()
  assert.ok(m.trimOrganizedChat(history, () => true))
  const before = m.listAll().memories
  const retained = m.loadChat(false)
  assert.equal(m.memoryProfileEntries(retained, before)[0].source.archived, true)
  m.clearMemory()
  await m.flushMemoryPersist()
  m.reloadMemory()
  assert.deepEqual(m.memoryProfileEntries(retained, before), [])
  assert.deepEqual(m.memoryProfileEntries(retained), [])
})

await test("discarding a message or trimming an edited version cannot certify an earlier shared experience", async m => {
  const ts = Date.now() - 10000
  const source = m.createChatMessage("user", "我和你一起完成了水彩画。", ts)
  const discarded = m.createChatMessage("user", "咱俩一起解决了时区问题。", ts + 1)
  files.set("chat.json", JSON.stringify([source, discarded, ...Array.from({length: 20},
    (_, i) => m.createChatMessage("assistant", "近期聊天", ts + i + 2))]))
  seed([], {summarizedMsgCount: 1})
  m.reloadMemory()
  for (const msg of [source, discarded]) m.addMemoriesFromText(msg.content, msg)
  await m.flushMemoryPersist()
  assert.equal(m.memoryProfileEntries(m.loadChat(false)).length, 2)
  assert.ok(m.discardChatMessages([discarded.id], []))
  assert.ok(m.acceptChatMessage({...source, revision: 1, content: "我和你一起完成了水彩画。现在有新计划。"}))
  assert.ok(m.trimOrganizedChat(m.loadChat(false), () => true))
  m.reloadMemory()
  assert.deepEqual(m.memoryProfileEntries(m.loadChat(false)), [])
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
  options.onAccepted(ready)
  options.onReplyCompleted("您好")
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

await test("reply completion does not reinforce a replacement under the same ID", async m => {
  const entry = item("exact", "我叫青叶", {type: "core"})
  seed([entry])
  const query = "我叫什么？"
  const options = m.memoryChatOptions(m.selectRecall(query), [{role: "user", content: query}], false)
  const ready = await options.prepareMessages()
  assert.ok(ready.some(message => message.content.includes("青叶")))
  options.onAccepted(ready)
  seed([{...entry, content: "我叫小雨", updatedAt: entry.updatedAt + 1}], {revision: 1})
  options.onReplyCompleted("青叶")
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

await test("stream acceptance records exposure once and only a complete reply reinforces", async m => {
  const before = Date.now() - 5 * 86400000
  seed([item("exact", "我叫青叶", {type: "core"}),
    item("goal", "复习日语", {type: "project", tags: ["goal"], createdAt: before, updatedAt: before})])
  m.setDiagEnabled(true)
  const user = {role: "user", content: "我叫什么？"}
  const bridge = window.NoriChat
  bridge.memoryDispatchToken = () => "snapshot"
  bridge.chatStream = () => assert.fail("unguarded stream")
  const count = () => m.listAll().memories.find(memory => memory.id === "exact").accessCount
  let previousReceipt
  let previousId
  for (const [outcome, exposure, strength] of [["cancel-before", 0, 0], ["fail-after", 1, 0],
    ["eof", 2, 0], ["complete", 3, 1]]) {
    const abort = new AbortController()
    let id, receipt, fail, finish
    bridge.chatStreamWithMemoryReceipt = (requestId, _url, _key, _model, json) => {
      assert.match(json, /青叶/)
      id = requestId
      receipt = window.__noriChatStreamAccepted
      fail = window.__noriChatError
      finish = window.__noriChatDone
    }
    const options = m.memoryChatOptions(m.selectRecall(user.content), [user], false)
    const pending = m.sendChatStream("https://test.example", "key", "test", [user],
      {onDelta() {}, onDone() {}, onError() {}}, false, abort.signal, options)
    await setImmediate()
    assert.ok(receipt)
    previousReceipt?.(previousId)
    receipt(previousId ?? "unrelated-id")
    assert.equal(m.memoryHealth().injects, outcome === "cancel-before" ? 0 : exposure - 1)
    if (outcome === "cancel-before") abort.abort()
    else {
      receipt(id); receipt(id)
      assert.equal(m.memoryHealth().injects, exposure)
      assert.equal(m.memoryHealth().lastInject.goalIncluded, true)
      assert.equal(count(), 0)
      assert.equal(m.listGoals()[0].lastGoalCareAt, undefined)
      if (outcome === "fail-after") fail('{"message":"连接中断"}')
      else finish(JSON.stringify({ok: true, content: "青叶", replyComplete: outcome === "complete"}))
    }
    await pending
    receipt(id)
    assert.equal(window.__noriChatStreamAccepted, undefined)
    assert.equal(m.memoryHealth().injects, exposure)
    assert.equal(count(), strength)
    previousReceipt = receipt; previousId = id
  }
})

await test("non-stream memory acceptance is request-scoped and separate from reinforcement", async m => {
  seed([item("exact", "我叫青叶", {type: "core"})])
  m.setDiagEnabled(true)
  const user = {role: "user", content: "我叫什么？"}
  const bridge = window.NoriChat
  bridge.memoryDispatchToken = () => "snapshot"
  bridge.chatRequest = () => assert.fail("unguarded request")
  let id, receipt, result
  bridge.chatRequestWithMemory = requestId => {
    id = requestId; receipt = window.__noriChatAccepted; result = window.__noriChatRes
  }
  for (const ok of [false, true]) {
    const options = m.memoryChatOptions(m.selectRecall(user.content), [user], false)
    const pending = m.sendChat("https://test.example", "key", "test", [user], false, options)
    await setImmediate()
    assert.ok(receipt)
    receipt("incorrect-id")
    assert.equal(m.memoryHealth().injects, Number(ok))
    receipt(id); receipt(id)
    result(JSON.stringify({requestId: id, ok, content: ok ? "青叶" : undefined}))
    assert.equal((await pending).ok, ok)
    assert.equal(m.memoryHealth().injects, Number(ok) + 1)
    assert.equal(m.listAll().memories[0].accessCount, Number(ok))
    assert.equal(window.__noriChatAccepted, undefined)
  }
})

await test("a completed recall receipt is deduplicated after reload and after another completion", async m => {
  seed([item("exact", "我叫青叶", {type: "core"})])
  const selection = m.selectRecall("我叫什么？")
  const startedAt = Date.now()
  m.reinforceRecall(selection, "original", ["exact"], startedAt)
  m.reinforceRecall(selection, "another", ["exact"], startedAt + 1)
  await m.flushMemoryPersist(); m.__resetMemorySessionForTest(); m.reloadMemory()
  m.reinforceRecall(selection, "original", ["exact"], startedAt)
  assert.equal(m.listAll().memories[0].accessCount, 2)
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
  const walking = [{id: "new-walk", ts: 100}]
  const blue = [{id: "new-blue", ts: 999}]
  seed([item("old", "我喜欢散步", {sourceMessages: [{id: "old-walk", ts: 50}]})])
  const r = await m.applyLlmMemoryDecision([item("walk", "我喜欢在公园散步", {sourceTs: 100, sourceMessages: walking}),
    item("blue", "我偏爱靛蓝色", {sourceTs: 999, sourceMessages: blue})], async () =>
    JSON.stringify({memory: [{id: "old", event: "UPDATE", text: "我喜欢在公园散步", factIds: ["walk", "blue"]}]}))
  assert.equal(r.updated, 1)
  await m.flushMemoryPersist(); m.reloadMemory()
  const memories = m.listAll().memories
  assert.equal(memories.find(x => x.id === "old").sourceTs, 100)
  assert.deepEqual(memories.find(x => x.id === "old").sourceMessages, walking)
  assert.deepEqual(memories.find(x => x.id === "blue").sourceMessages, blue)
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
  assert.equal(history.content, "考雅思七分"); assert.equal(history.goalOutcome, "completed"); assert.equal(m.selectGoalCare(), null)
})
await test("late goal completion cannot close a changed candidate", async m => {
  seed([item("goal", "考雅思七分", {type: "project", tags: ["goal"]})])
  await m.pruneDoneGoals("我雅思考完了", async () => {m.pinMemory("goal", true); return '{"done":[{"id":"goal"}]}'})
  assert.equal(m.listGoals().length, 1)
})
await test("completed and abandoned goals keep independent history and can be started again", async m => {
  const goals = [["book", "读完小说"], ["exam", "考雅思"], ["site", "做网站"]]
  seed(goals.map(([id, content]) => item(id, content, {type: "project", tags: ["goal"]})))
  const text = "读完小说这个目标完成了，考雅思我放弃了，做网站快完成了。"
  const decision = (id, outcome, quote) => ({id, outcome, quote})
  const raw = done => async () => JSON.stringify({done})
  assert.deepEqual(await m.pruneDoneGoals(text, raw([
    decision("exam", "completed", "读完小说这个目标完成了"),
    decision("site", "abandoned", "做网站我放弃了"),
  ])), [])
  assert.deepEqual(new Set(await m.pruneDoneGoals(text, raw([
    decision("book", "completed", "读完小说这个目标完成了"),
    decision("exam", "abandoned", "考雅思我放弃了"),
    decision("site", "completed", "做网站快完成了"),
  ]))), new Set(["读完小说", "考雅思"]))
  m.reloadMemory()
  assert.deepEqual(m.listGoals().map(x => x.id), ["site"])
  assert.deepEqual(new Map(m.listInvalidMemories().map(x => [x.id, x.goalOutcome])),
    new Map([["book", "completed"], ["exam", "abandoned"]]))
  assert.equal(m.listDeletedMemories().length, 0)
  assert.equal(m.restoreMemory("exam"), true)
  assert.equal(m.addGoal("读完小说"), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.listGoals().find(x => x.id === "exam").goalOutcome, undefined)
  assert.equal(m.deriveProfile(m.listGoals(), []).filter(x => x.scope === "goal").length, 3)
  assert.equal(m.listInvalidMemories().find(x => x.id === "book").goalOutcome, "completed")
})
await test("reported, hypothetical, and unfinished goals never start a closure request", async m => {
  seed([item("site", "做网站", {type: "project", tags: ["goal"]})])
  let calls = 0
  for (const text of ["我朋友的网站完成了", "网站还没做完了", "网站快完成了", "如果网站做完了", "网站完成了？", "朋友说：‘网站做完了’"]) {
    assert.deepEqual(await m.pruneDoneGoals(text, async () => { calls++; return '{"done":["site"]}' }), [])
  }
  assert.equal(calls, 0)
})
await test("quoted preferences retain exact work titles, source offsets, and independent polarity", async m => {
  const source = {role: "user", content: '我喜欢看《Hello, World?》。我喜欢看"Hello World?"。', id: "work-titles", ts: Date.now()}
  const mentions = () => true
  assert.ok(m.groundAutomaticFact("用户喜欢电影「Hello, World?」", [source], mentions))
  assert.deepEqual(m.extractMemories("我最喜欢的电影是《星际穿越》").map(x => x.content), ["我最喜欢的电影是《星际穿越》"])
  for (const fact of ['喜欢"Hello, World?"吗', '喜欢"Hello, World?"？', '喜欢"Hello, World?', '不喜欢《Hello, World?》', '喜欢《Hello! World?》', '最喜欢《Hello, World?》']) {
    assert.equal(m.groundAutomaticFact(fact, [source], mentions), null, fact)
  }
  for (const content of ['朋友说：“我喜欢《沙丘》”', '如果我喜欢《沙丘》', '我朋友喜欢《沙丘》', '我喜欢《沙丘', '我喜欢《》']) {
    assert.deepEqual(m.extractMemories(content), [], content)
  }
  await m.extractMemoriesSmart(source.content, null, [], source)
  await m.flushMemoryPersist(); m.reloadMemory()
  const comma = m.listAll().memories.find(x => x.content.includes(","))
  assert.ok(comma)
  assert.deepEqual(comma.sourceMessages[0].ranges.map(({start, end}) => source.content.slice(start, end)), ["我喜欢看《Hello, World?》"])
  assert.equal(m.listAll().memories.length, 2)
  assert.equal(m.deriveProfile(m.listAll().memories, [source]).length, 2)
  m.addMemoriesFromText("我不喜欢《Hello World?》了")
  assert.ok(m.listAll().memories.some(x => x.id === comma.id))
  assert.ok(m.listInvalidMemories().some(x => x.content === '我喜欢看"Hello World?"'))
  assert.equal(m.deleteMemory(comma.id), true)
  assert.deepEqual(m.memoryHistoryForAi([source], true).map(x => x.content), ['我喜欢看"Hello World?"。'])
  assert.equal(m.addMemoriesFromText("我喜欢「Hello, World?」"), 0)
  assert.equal(m.addMemoriesFromText("我喜欢《Hello World!》"), 1)
})
await test("history organizing preserves a quoted work preference with its original evidence", async m => {
  const text = "我喜欢看《Hello, World?》"
  const messages = [
    {role: "user", id: "movie-title", content: `${text}。`},
    ...Array.from({length: 43}, () => ({role: "user", content: "后续聊天"})),
  ].map((message, index) => ({...message, ts: Date.now() + index}))
  await m.summarizeIfNeeded(messages, async prompt => {
    assert.match(prompt, /完整保留作品名/)
    return '[1] 用户谈到电影偏好。\n===MEM===\n' + JSON.stringify({items: [
      {type: "preference", content: "我喜欢电影《Hello, World?》", importance: .9},
      {type: "preference", content: "我喜欢电影《Hello World?》", importance: .9},
    ]})
  }, true, true)
  await m.flushMemoryPersist(); m.reloadMemory()
  const records = m.listAll().memories
  assert.deepEqual(records.map(x => x.content), ["我喜欢电影《Hello, World?》"])
  assert.deepEqual(records[0].sourceMessages[0].ranges, [{start: 0, end: text.length}])
})
await test("local midnight and Monday expire queued wishes even after reinforcement and reload", async m => {
  const actual = Date.now
  let clock = Date.parse("2026-10-11T23:59:00+05:30")
  Date.now = () => clock
  try {
    const user = {...m.createChatMessage("user", "今天我不想游泳。这周我不想登山。最近我想休息。"), utcOffsetMinutes: 330}
    assert.equal(m.addMemoriesFromText(user.content, user), 3)
    const queued = m.selectRecall("游泳")
    const opening = m.selectOpeningRecall("登山")
    assert.match(m.materializeRecall(queued).text, /今天我不想游泳/)
    assert.match(m.materializeRecall(opening).text, /这周我不想登山/)
    m.reinforceRecall(queued, "delivered", m.materializeRecall(queued).ids)
    await m.flushMemoryPersist(); m.reloadMemory()
    clock += 60000
    assert.equal(m.materializeRecall(queued).text, "")
    assert.equal(m.materializeRecall(opening).text, "")
    assert.equal(m.recallForQuery("游泳"), "")
    assert.match(m.recallForQuery("休息"), /最近我想休息/)
    await m.selectRecallSmart("登山", async prompt => {
      assert.doesNotMatch(prompt, /不想登山|不想游泳/)
      return "[]"
    })
    clock = user.ts + 7 * 86400000
    assert.equal(m.recallForQuery("休息"), "")
    assert.equal(m.listAll().memories.length, 3)
  } finally { Date.now = actual }
})

await test("a model cannot change a temporary wish into a lasting dislike", async m => {
  const preference = m.createChatMessage("user", "我喜欢游泳。")
  m.addMemoriesFromText(preference.content, preference)
  const user = m.createChatMessage("user", "今天我不喜欢游泳。")
  await m.extractMemoriesSmart(user.content, async () => JSON.stringify({facts: [
    {content: "我不喜欢游泳", type: "preference", importance: .9},
    {content: "今天我不喜欢游泳", type: "core", importance: .9},
  ]}), [], user)
  assert.deepEqual(m.listAll().memories.map(x => [x.content, x.type, !!x.invalidAt]), [
    ["喜欢游泳", "preference", false], ["今天我不喜欢游泳", "event", false]])
})

await test("shared events reject roleplay, assumptions, reported conversations and unverified participants", async m => {
  for (const text of ["我和朋友一起解决了着色问题。", "如果我和你一起参加了露营就好了。", "咱俩一起去过海边吗？",
    "朋友说，我和你一起完成了设计。", "我们一起完成了作业。", "角色扮演：我和你参加了社团。", "上次我和你聊过什么？"]) {
    assert.equal(m.extractMemories(text).length, 0, text)
  }
  const source = m.createChatMessage("user", "我和你一起完成了水彩画。")
  m.addMemoriesFromText(source.content, source)
  assert.equal(m.memoryProfileEntries([{...source, content: "我和朋友一起完成了水彩画。"}]).length, 0)
  assert.equal(m.memoryProfileEntries([{...source, origin: "touch"}]).length, 0)
  assert.equal(m.memoryProfileEntries([{...source, role: "assistant"}]).length, 0)
})

await test("household pet wording preserves counts, other owners, and both sources", async m => {
  const base = "养了两只仓鼠"
  for (const different of ["我家养了一只仓鼠", "小晴家养了两只仓鼠", "我家养了两只小猫", "我家养了两只仓鼠和小猫"]) {
    assert.equal(m.isSameContent(base, different), false)
  }
  seed([item("one", base, {type: "fact", sourceMessages: [{id: "a"}]}),
    item("two", "我家" + base, {type: "fact", sourceMessages: [{id: "b"}]})])
  m.reloadMemory()
  const facts = m.listAll().memories
  assert.equal(facts.length, 1)
  assert.deepEqual(facts[0].sourceMessages.map(source => source.id).sort(), ["a", "b"])
})

await test("a preference question cannot drop its category when filling lexical recall", async m => {
  seed([item("pet", "我喜欢猫"), item("coffee", "我喜欢咖啡"), item("film", "我喜欢电影《星夜》"), item("fur", "我喜欢猫毛")])
  assert.deepEqual(m.materializeRecall(m.selectRecall("我喜欢什么动物？")).ids, ["pet"])
  assert.deepEqual(m.materializeRecall(m.selectRecall("我喜欢什么恐怖电影？")).ids, [])
})

await test("indirect media queries require an unambiguous personal preference", async m => {
  const game = item("g1", "我喜欢玩浮岛", {kw: ["游戏"]})
  const film = item("f1", "我最喜欢的电影是回声", {kw: ["悬疑片"]})
  seed([game, film])
  const ids = query => m.materializeRecall(m.selectRecall(query)).ids
  assert.deepEqual(ids("推荐一部有趣的影片"), ["f1"])
  assert.deepEqual(ids("再聊聊回声这部电影"), ["f1"])
  for (const q of ["朋友想看那部影片", "那个沙盒作品的版权", "不想看这部影片", "那个开放世界作品怎么开发", "剪辑影片的步骤",
    "我常玩的回合制手游", "那个开放世界游戏", "木舟那个沙盒作品", "想看太空题材的电影", "推荐一部适合幼儿的影片"]) {
    assert.deepEqual(ids(q), [], q)
    const offline = await m.selectRecallSmart(q, async () => { throw new Error("offline") })
    assert.deepEqual(m.materializeRecall(offline).ids, [], q)
  }
  seed([game, film, item("g2", "我喜欢玩森林", {kw: ["游戏"]}), item("f2", "我喜欢电影夜雨")], {revision: 1})
  m.reloadMemory()
  assert.deepEqual(ids("推荐一部有趣的影片"), [])
  assert.deepEqual(ids("我常玩的回合制手游"), [])
})

await test("media qualifiers must be supported by the same record on local and failed smart lookup", async m => {
  const other = item("g1", "我喜欢玩浮岛", {kw: ["游戏", "木舟", "沙盒"]})
  seed([other, item("g2", "我喜欢玩森林", {kw: ["游戏", "露台", "开放世界"]}),
    item("g3", "我爱玩星河", {kw: ["游戏", "木舟", "开放世界", "回合制", "手游"]}),
    item("f1", "我最喜欢的电影是回声", {kw: ["悬疑片"]}), item("f2", "我爱看太空题材的电影《星夜》"),
    item("f3", "同事喜欢的电影是《海岸》", {kw: ["幼儿"]})])
  for (const [q, expected] of [
    ["木舟那个开放世界作品", ["g3"]], ["我常玩的回合制手游", ["g3"]],
    ["想看太空题材的电影", ["f2"]], ["想看《回声》这部电影", ["f1"]],
    ["露台那个沙盒游戏", []], ["我想玩回合制网游", []], ["推荐一部适合幼儿的电影", []],
    ["适合幼儿的电影有哪些？", []], ["沙盒游戏有推荐吗", ["g1"]], ["浮岛", ["g1"]],
  ]) {
    assert.deepEqual(m.materializeRecall(m.selectRecall(q)).ids, expected, q)
    const offline = await m.selectRecallSmart(q, async () => "not-json")
    assert.deepEqual(m.materializeRecall(offline).ids, expected, q)
  }
  const empty = await m.selectRecallSmart("木舟那个开放世界作品", async () => "[]")
  assert.deepEqual(m.materializeRecall(empty).ids, [])
  assert.deepEqual(m.recallMemories([other], "我喜欢玩浮岛这个开放世界游戏").hits.map(x => x.id), ["g1"])
})

await test("ordinary change of mind suppresses old advice only for the same activity", m => atMidnight(async (user, tick) => {
  const first = user("我今天不想喝咖啡。", "initial")
  m.addMemoriesFromText(first.content, first)
  await m.flushMemoryPersist()
  const queued = m.selectRecall("喝咖啡")
  tick(2000)
  const sent = change => {
    const input = [first, user(change, "new"), user("那咖啡呢？", "ask")]
    return m.memoryChatOptions(queued, input, false).prepareMessages().map(x => x.content).join("\n")
  }
  for (const change of ["算了，我还是想喝咖啡了。", "我改变主意了，想喝咖啡。", "还是想喝咖啡。", "我又想喝咖啡了。"]) {
    assert.doesNotMatch(sent(change), /不想喝咖啡/, change)
    assert.ok(sent(change).includes(change))
  }
  for (const change of ["我还是想喝茶。", "她说，我还是想喝咖啡了。", "我还是想喝咖啡吗？", "我还是想喝咖啡牛奶。"]) {
    assert.match(sent(change), /不想喝咖啡/, change)
  }
}))

for (const [split, punctuation] of [[false, "。"], [true, "。"], [true, "，"]]) {
  await test("mixed summary references retain independent facts across midnight " + split + punctuation, m => atMidnight(async (user, tick) => {
    const input = split ? [user("我今天不想喝咖啡。", "a"), user("我喜欢练字。", "b")] :
      [user("我今天不想喝咖啡。我喜欢练字。", "a")]
    const content = "用户今天不想喝咖啡" + punctuation + "用户喜欢练字。"
    const history = [...input, ...Array.from({length:20}, (_, i) => m.createChatMessage("assistant", "最近的对话", Date.now() + i + 1))]
    assert.ok(await m.summarizeIfNeeded(history, async () => JSON.stringify({
      summary:[{refs:split ? [1,2] : [1], text:content}], items:[]}), true, true))
    await m.flushMemoryPersist()
    m.reloadMemory()
    assert.match(m.summaryBlock(), /不想喝咖啡/)
    tick(180000)
    assert.doesNotMatch(m.summaryBlock(), /喝咖啡/)
    assert.match(m.summaryBlock(), /喜欢练字/)
    assert.equal(m.listAll().summaries[0].content, content)
  }))
}

await test("day requests use the original midnight, including after journal compression", m => atMidnight(async (user, tick) => {
  const first = user("今天别提醒我。", "day", -3600000)
  assert.ok(m.acceptChatMessage(first))
  assert.ok(m.acceptChatMessage(user("嗯", "ack")))
  assert.ok(!m.allowAmbientFromChat())
  assert.ok(m.trimChatPrefix([first], 0, () => true))
  assert.ok(!m.allowAmbientFromChat())
  tick(180000)
  assert.ok(m.allowAmbientFromChat())
}))

await test("a lasting opt-out follows only the requested goal across compression, reload and selective consent", m => atMidnight(async (user, tick) => {
  const before = Date.now() - 5 * 86400000
  const opts = {type:"project", tags:["goal"], createdAt:before, updatedAt:before}
  seed([item("a", "练习吉他", opts), item("b", "跑步", {...opts, updatedAt:before+1000})])
  const first = user("以后别再提醒我练吉他了。", "stop")
  const queued = m.memoryChatOptions(m.selectRecall("练习吉他"), [user("早啊", "ask")], false)
  const prompts = () => queued.prepareMessages().filter(x => x.role === "system").map(x => x.content).join("\n")
  assert.ok(m.acceptChatMessage(first))
  assert.ok(m.acceptChatMessage(user("嗯", "ack")))
  assert.ok(m.trimChatPrefix([first], 0, () => true))
  assert.doesNotMatch(JSON.stringify(m.loadChat(false)[0]), /吉他/)
  tick(86400000)
  m.reloadMemory()
  assert.equal(m.ambientGoalFromChat().id, "b")
  assert.match(prompts(), /跑步/)
  assert.doesNotMatch(prompts(), /吉他/)
  assert.ok(m.acceptChatMessage(user("以后别再催我跑步了。", "stop2")))
  assert.ok(m.acceptChatMessage(user("可以继续聊了。", "chat")))
  assert.equal(m.ambientGoalFromChat(), null)
  assert.ok(m.acceptChatMessage(user("现在可以提醒我练吉他了。", "yes")))
  assert.equal(m.ambientGoalFromChat().id, "a")
  assert.ok(m.acceptChatMessage(user("以后别再提醒我练吉他了。", "stop3")))
  assert.equal(m.ambientGoalFromChat(), null)
  assert.ok(m.listGoals().every(x => !x.lastGoalCareAt))
}))

await test("chat consent never reopens a day-long reminder restriction before local midnight", m => atMidnight(async (user, tick) => {
  const before = Date.now() - 5 * 86400000
  seed([item("music", "练吉他", {type:"project", tags:["goal"], createdAt:before, updatedAt:before})])
  const stop = user("今天别催我。", "day", -7200000)
  assert.ok(m.acceptChatMessage(stop))
  assert.ok(m.acceptChatMessage(user("现在可以继续聊了。", "yes", -1000)))
  assert.ok(m.trimChatPrefix(m.loadChat(false), 0, () => true))
  const reader = await import(`${pathToFileURL(path.join(output, "test.mjs"))}?quiet-${seq++}`)
  const next = user("在吗？", "ask")
  const options = reader.memoryChatOptions(reader.selectRecall("练吉他"), [next], false)
  const sent = () => options.prepareMessages().filter(x => x.role === "system").map(x => x.content).join("\n")
  try {
    assert.ok(reader.allowAmbientFromChat())
    assert.equal(reader.ambientGoalFromChat(), null)
    assert.doesNotMatch(sent(), /自然地关心|练吉他/)
    tick(180000)
    assert.equal(reader.ambientGoalFromChat()?.id, "music")
    assert.match(sent(), /自然地关心/)
  } finally { reader.__resetMemorySessionForTest() }
}))

await test("ordinary questions, reminder consent, per-goal and all-goal consent stay distinct", m => atMidnight(async (user, tick) => {
  const before = Date.now() - 5 * 86400000
  const opts = {type:"project", tags:["goal"], createdAt:before, updatedAt:before}
  seed([item("music", "练吉他", opts), item("run", "跑步", {...opts, updatedAt:before+1})])
  let id = 0
  const say = text => { tick(100); assert.ok(m.acceptChatMessage(user(text, "turn-" + ++id))) }
  const next = user("在吗？", "ask")
  const options = m.memoryChatOptions(m.selectRecall("练吉他"), [next], false)
  const sent = () => options.prepareMessages().filter(x => x.role === "system").map(x => x.content).join("\n")
  say("以后别再提醒我练吉他了。")
  say("以后不要再催我了。")
  assert.ok(m.trimChatPrefix(m.loadChat(false), 0, () => true))
  tick(86400000)
  for (const text of ["你可以问我了", "现在可以继续聊了", "朋友说可以提醒我练吉他了", "“恢复全部提醒”怎么翻译",
    "可以提醒我练吉他了吗？", "恢复所有提醒？", "先别恢复所有提醒"]) {
    say(text)
    say("嗯。")
    assert.ok(m.allowAmbientFromChat(), text)
    assert.equal(m.ambientGoalFromChat(), null, text)
    assert.doesNotMatch(sent(), /自然地关心|练吉他/, text)
  }
  say("可以提醒我了。")
  assert.equal(m.ambientGoalFromChat()?.id, "run")
  assert.doesNotMatch(sent(), /练吉他/)
  say("以后别再催我跑步。")
  say("可以问我了。")
  assert.equal(m.ambientGoalFromChat(), null)
  say("恢复练吉他的提醒。")
  assert.equal(m.ambientGoalFromChat()?.id, "music")
  say("今后不用提醒我练吉他。")
  assert.equal(m.ambientGoalFromChat(), null)
  say("请恢复所有目标提醒。")
  assert.equal(m.ambientGoalFromChat()?.id, "music")
  say("以后不要再问我练吉他了。")
  assert.equal(m.ambientGoalFromChat()?.id, "run")
  assert.ok(m.listGoals().every(x => !x.lastGoalCareAt))
}))

await test("requests for space and distress skip due reminders without consuming cooldown", async m => {
  const before = Date.now() - 5 * 86400000
  const goal = {type: "project", tags: ["goal"], createdAt: before, updatedAt: before}
  seed([item("private", "复诊做手术", goal), item("due", "练习吉他", goal)])
  assert.equal(m.selectGoalCare().id, "due")
  for (const query of ["我想静一静", "请不要再追问", "我好累", "别催我了", "我今天很难过"]) {
    const user = m.createChatMessage("user", query)
    const ready = m.memoryChatOptions(m.selectRecall(query), [user], false).prepareMessages()
    assert.ok(!ready.some(x => x.content.includes("自然地关心")))
    assert.equal(m.allowAmbientAfterChat([user, m.createChatMessage("assistant", "好的")]), false)
    assert.equal(m.allowAmbientAfterChat([{...user, ts: before}]), true)
  }
  assert.equal(m.selectGoalCare("下午好").id, "due")
  assert.ok(m.listGoals().every(x => !x.lastGoalCareAt))
})

await test("quiet requests outlive acknowledgments but explicit consent and expiry release them", async m => {
  const before = Date.now() - 5 * 86400000
  const goal = {type: "project", tags: ["goal"], createdAt: before, updatedAt: before}
  seed([item("private", "复诊做手术", goal), item("due", "练习吉他", goal)])
  const user = text => m.createChatMessage("user", text)
  const reminder = messages => m.memoryChatOptions(m.selectRecall(messages.at(-1).content), messages, false)
    .prepareMessages().some(x => x.role === "system" && x.content.includes("自然地关心"))
  for (const query of ["我想静一静", "不要再提我的目标了", "别再提醒我练习吉他了", "请不要再追问", "先别打扰我"]) {
    const first = user(query)
    const rest = [m.createChatMessage("assistant", "可以继续聊了"), {...user("可以继续聊了"), origin: "touch"},
      user("她说可以继续聊了"), user("“现在可以提醒我了”"), user("嗯")]
    assert.equal(reminder([first, ...rest]), false, query)
    assert.equal(m.allowAmbientAfterChat([first, ...rest]), false)
    assert.equal(reminder([first, ...rest, user("现在可以继续聊了")]), true)
    assert.equal(m.allowAmbientAfterChat([first, ...rest, user("可以提醒我了")]), true)
    assert.equal(reminder([{...first, ts: Date.now() - 30 * 60000}, ...rest]), true)
    assert.deepEqual(m.materializeRecall(m.selectRecall(query)).ids, [])
  }
  for (const report of ["朋友说我想静一静", "他说，别再催我了", "“我想静一静”是什么意思", "我不想提高音量"]) {
    assert.equal(reminder([user(report), user("嗯")]), true, report)
  }
  assert.ok(m.listGoals().every(x => !x.lastGoalCareAt))
})

await test("dispatch and ambient respect a newer shared quiet request, including after a journal trim", async m => {
  const before = Date.now() - 5 * 86400000
  seed([item("due", "练习吉他", {type: "project", tags: ["goal"], createdAt: before, updatedAt: before})])
  const stale = m.createChatMessage("user", "我练习吉他的目标是什么？")
  const request = m.memoryChatOptions(m.selectRecall(stale.content), [stale], false)
  const reminder = () => request.prepareMessages().some(x => x.role === "system" && x.content.includes("自然地关心"))
  const recalled = () => request.prepareMessages().some(x => x.role === "system" && x.content.includes("练习吉他"))
  assert.ok(m.acceptChatMessage(stale))
  assert.ok(reminder())
  assert.ok(recalled())
  assert.ok(m.acceptChatMessage(m.createChatMessage("user", "别再提醒我练习吉他了")))
  assert.ok(m.acceptChatMessage(m.createChatMessage("user", "嗯")))
  assert.equal(reminder(), false)
  assert.equal(recalled(), false)
  assert.equal(m.allowAmbientFromChat(), false)
  const ask = m.createChatMessage("user", "你还记得我练习吉他的目标吗？")
  assert.ok(m.acceptChatMessage(ask))
  const direct = m.memoryChatOptions(m.selectRecall(ask.content), [ask], false).prepareMessages()
  assert.ok(direct.some(x => x.role === "system" && x.content.includes("练习吉他")))
  assert.ok(!direct.some(x => x.content.includes("自然地关心")))
  assert.ok(m.trimChatPrefix(m.loadChat(false).slice(0, 2), 0, () => true))
  assert.equal(m.loadChat(false)[0].placeholder, true)
  assert.equal(reminder(), false)
  assert.equal(recalled(), false)
  assert.equal(m.allowAmbientFromChat(), false)
  assert.ok(m.acceptChatMessage(m.createChatMessage("user", "现在可以提醒我了")))
  assert.ok(reminder())
  assert.ok(m.allowAmbientFromChat())
  assert.ok(m.listGoals().every(x => !x.lastGoalCareAt))
  files.set("chat.json", "{")
  assert.equal(reminder(), false)
  assert.equal(m.allowAmbientFromChat(), false)
})

await test("goal preparation is read-only and replayed display receipts do not restart cooldown", async m => {
  const before = Date.now() - 5 * 86400000
  seed([item("goal", "考雅思七分", {type: "project", tags: ["goal"], createdAt: before, updatedAt: before})])
  const first = m.selectGoalCare(); assert.ok(first)
  assert.deepEqual(m.selectGoalCare(), first)
  assert.equal(m.listGoals()[0].updatedAt, before)
  assert.equal(m.commitGoalCare(first), true); assert.equal(m.selectGoalCare(), null)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.equal(m.commitGoalCare(first), false)
  assert.equal(m.selectGoalCare(), null)
})
await test("live user evidence retains message identity and original offset", async m => {
  const source = {role: "user", content: "先聊聊。  其实我喜欢猫。", id: "submitted-user", ts: 1731000000000, utcOffsetMinutes: 480, origin: "input"}
  await m.extractMemoriesSmart(source.content, null, [], source); await m.flushMemoryPersist(); m.reloadMemory()
  const fact = m.listAll().memories.find(x => x.content.includes("猫"))
  const start = source.content.indexOf("我喜欢猫")
  assert.deepEqual(fact.sourceMessages, [{id: source.id, ts: source.ts, utcOffsetMinutes: 480,
    textVersion: m.textFingerprint(source.content), ranges: [{start, end: start + "我喜欢猫".length}]}])
})
await test("extraction drops mismatched sources and results from an edited source", async m => {
  const source = {role: "user", content: "我的书架上有三本园艺书", id: "submitted-user", ts: Date.now()}
  const llmReply = JSON.stringify({facts: [{content: source.content, type: "fact"}]})
  await m.extractMemoriesSmart("我叫小白", async () => assert.fail("mismatch reached model"), [], source)
  assert.deepEqual(m.listAll().memories, [])
  seed([item("cabinet", "我的书架上有两本园艺书", {type: "fact"})]); m.reloadMemory()
  let calls = 0
  await m.extractMemoriesSmart(source.content, async () => {
    if (++calls === 1) return llmReply
    source.content = "我的书架上只有工具"
    return JSON.stringify({memory: []})
  }, [], source)
  assert.equal(calls, 2)
  assert.deepEqual(m.listAll().memories.map(x => x.id), ["cabinet"])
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
  assert.deepEqual(memories[0].sourceMessages, [{id: "good-source", ts: start, utcOffsetMinutes: undefined,
    textVersion: m.textFingerprint(messages[0].content), ranges: [{start: 0, end: "我喜欢种花".length}]}])
  assert.equal(m.listAll().summaries.length, 0)
  assert.equal(m.safeTrimDrop(messages.length), 0)
})

await test("split organization only grounds facts in the part the model saw", async m => {
  const firstPart = "闲聊。".repeat(3000)
  const offeredText = "我喜欢爵士乐"
  const source = {role: "user", id: "long-source", ts: Date.now(), content: firstPart + offeredText + "。"}
  const messages = [source, ...Array.from({length: 20}, (_, i) => ({
    role: "assistant", content: "最近的聊天", ts: source.ts + i + 1,
  }))]
  const raw = fact => '[99] 聊到主题。\n===MEM===\n' +
    JSON.stringify({items: [{type: "preference", content: fact, importance: .9}]})
  let calls = 0
  const summarize = secondFact => m.summarizeIfNeeded(messages, async () => raw(calls++ === 0 ? offeredText : secondFact), true, true)
  assert.equal(await summarize("我喜欢小提琴"), false)
  assert.equal(calls, 2)
  assert.deepEqual(m.listAll().memories, [])
  calls = 0
  assert.equal(await summarize(offeredText), false)
  assert.equal(calls, 2)
  const [saved] = m.listAll().memories
  assert.equal(saved.content, offeredText)
  assert.deepEqual(saved.sourceMessages[0].ranges, [{start: firstPart.length, end: firstPart.length + offeredText.length}])
  assert.equal(saved.sourceMessages[0].textVersion, m.textFingerprint(source.content))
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
    assert.deepEqual(beijing.sourceMessages ?? [], legacy ? [] : [{id: "message-0", ts: 100, utcOffsetMinutes: 480,
      textVersion: m.textFingerprint(messages[0].content), ranges: [{start: 0, end: messages[0].content.length}]}])
  })
}
await test("generated touch descriptions are not user fact sources", async m => {
  const source = {role: "user", content: "我叫小明", id: "touch", ts: Date.now(), origin: "touch"}
  await m.extractMemoriesSmart(source.content, async () => {throw Error("must not run")}, [], source)
  assert.equal(m.listAll().memories.length, 0)
})
console.log(`V3.6.3: ${passed} passed, ${failed} failed (synthetic bridge; no device/quality claim)`)
process.exitCode = failed ? 1 : 0

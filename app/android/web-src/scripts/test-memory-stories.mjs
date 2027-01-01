/** Replay labeled conversations against today's source. No network or device storage. */
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from "node:fs"
import {createHash} from "node:crypto"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {stories} from "./testing/memory-stories.mjs"
import assert from "node:assert/strict"

const root = path.resolve(import.meta.dirname, "..")
const dir = mkdtempSync(path.join(root, "tmp-memcheck/_v363-stories-"))
const pkg = readdirSync(path.join(root, "node_modules/.pnpm")).find(x => x.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(root, "node_modules/.pnpm", pkg, "node_modules/esbuild/lib/main.js")))
const bundle = path.join(dir, "story.mjs")
await build({stdin: {contents: 'export * from "./src/services/memory"; export * from "./src/services/memory/context"; export * from "./src/services/chat"; export * from "./src/services/chat/memoryWork"; export * from "./src/services/chat/organizeHistory";', resolveDir: root},
  outfile: bundle, bundle: true, platform: "neutral", format: "esm", plugins: [{name: "raw", setup(b) {
    b.onResolve({filter: /\?raw$/}, a => ({path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: "raw"}))
    b.onLoad({filter: /./, namespace: "raw"}, a => ({loader: "text", contents: readFileSync(a.path, "utf8")}))
  }}]})
const day = 86400000
const start = Date.parse("2026-10-10T09:00:00+08:00")
const actualNow = Date.now
let now = start
Date.now = () => now
const cfg = {memoryRealtimeExtract: true, memoryLlmExtract: false, baseUrl: "https://example.invalid", apiKey: "fixture", model: "fixture"}
const reports = []
const active = m => m.listAll().memories.filter(x => !x.invalidAt && !x.fadedAt && !x.deletedAt)
const matches = (item, value) => /^(不)?喜欢/.test(value) ? item.content.replace(/^我/, "") === value : item.content.includes(value)
const has = (m, value) => active(m).some(item => matches(item, value))
const run = async (s, id) => {
  now = start
  const files = new Map()
  const payloads = []
  globalThis.window = {NoriChat: {
    readFile: name => files.get(name) ?? "",
    writeFile(name, text) {files.set(name, text); return "ok"},
    writeFileIfUnchanged(name, expected, text) {return (files.get(name) ?? "") === expected ? this.writeFile(name, text) : "conflict"},
    chat(_url, _key, _model, json) {
      payloads.push(JSON.parse(json))
      window.__noriChatRes(JSON.stringify({ok: true, content: "好。"}))
    },
  }}
  const client = label => import(pathToFileURL(bundle).href + "?story=" + id + label)
  const main = await client("main")
  const bubble = await client("bubble")
  const errors = []
  const check = (value, reason) => {if (!value) errors.push(reason)}
  const say = async (m, line) => {
    now += 1000
    const user = m.createChatMessage("user", line)
    m.prepareChatMemoryWork(user, line, cfg)
    if (!m.acceptChatMessage(user)) throw new Error("journal unavailable")
    await m.resumeChatMemoryWork(() => cfg, () => {})
    if (!await m.flushMemoryPersist()) throw new Error("persistence failed")
    return user
  }
  const request = async (m, history = [], selection = m.selectRecall(s.query)) => {
    const input = [...history, m.createChatMessage("user", s.query)]
    const count = payloads.length
    const result = await m.sendChat(cfg.baseUrl, cfg.apiKey, cfg.model, input, false, m.memoryChatOptions(selection, input, false))
    if (!result.ok || payloads.length !== count + 1) throw new Error("request missing")
    const sent = payloads.at(-1)
    assert.equal(sent.at(-1).content, s.query)
    return sent.slice(0, -1).map(x => x.content).join("\n")
  }
  const first = await say(main, s.turns[0])
  if (s.old) check(has(main, s.old), "首条未记入")
  if (s.goal) check(main.addGoal(s.goal), "手动目标未建立")
  await main.flushMemoryPersist()
  bubble.reloadMemory()
  if (s.removed) {
    const victim = active(main).find(x => x.content.includes(s.removed))
    check(!!victim && has(main, s.kept), "两项未独立提取")
    const queued = bubble.selectRecall(s.query)
    check(main.backupMemoryNow(), "没有普通备份")
    check(victim && main.deleteMemory(victim.id), "未删除")
    await main.flushMemoryPersist()
    const live = await request(bubble, [first], queued)
    check(!live.includes(s.removed) && live.includes(s.kept), "旧窗口发送范围错误")
    check(main.restoreMemoryBackup(), "备份恢复失败")
    await main.flushMemoryPersist()
  }
  now += day
  const second = await say(bubble, s.turns[1])
  main.reloadMemory()
  if (s.goal) {
    const goal = main.listGoals().find(x => x.content === s.goal)
    const proposal = {id: goal?.id, quote: s.turns[1], outcome: s.outcome ?? "completed"}
    await main.pruneDoneGoals(second.content, async () => JSON.stringify({done: [proposal]}), [], second)
    await main.flushMemoryPersist()
    main.reloadMemory()
    const ended = main.listInvalidMemories().find(x => x.id === goal?.id)
    check(s.outcome ? ended?.goalOutcome === s.outcome : main.listGoals().some(x => x.id === goal?.id), "目标状态错误")
  }
  const reader = await client("restart")
  const text = await request(reader, s.removed ? [first, second] : [])
  if (s.removed) {
    check(!has(reader, s.removed) && !text.includes(s.removed), "删除后重现")
    check(has(reader, s.kept) && text.includes(s.kept), "独立事实丢失")
    check(reader.loadChat(false).some(x => x.id === first.id && x.content === first.content), "原话被改写")
  } else if (s.old) {
    check(has(reader, s.current) && !has(reader, s.old), "改口后生效项错误")
    check(text.includes(s.current) && (!text.includes(s.old) || s.current.includes(s.old)), "改口后召回错误")
  } else if (s.values) {
    check(s.values.every(x => has(reader, x)), "独立偏好未并存")
    check(s.values.every(x => text.includes(x)), "偏好召回不完整")
  } else if (s.forbidden) {
    check(!has(reader, s.forbidden) && !text.includes(s.forbidden), "非本人或非当前事实被采纳")
    check(has(reader, "木雕"), "对照偏好丢失")
  } else if (s.need) {
    check(text.includes(s.need), "未带入当前处境")
    const queued = reader.selectRecall(s.query)
    check(!active(reader).some(x => x.content.includes(s.need) && x.type !== "event"), "短期处境固化")
    now += 14 * day
    check(!(await request(reader, [], queued)).includes(s.need), "旧队列带入过期处境")
    const later = await request(reader)
    check(!later.includes(s.need), "过期处境仍被带入")
    check(later.includes("喜欢" + s.topic), "长期偏好丢失")
  } else if (s.topic) {
    check(reader.memoryProfileEntries(reader.loadChat(false)).some(x => x.scope === "experience" && x.source?.id === second.id), "经历无法核对原话")
    check(text.includes(s.topic) && text.includes(s.turns[1].slice(0, -1)), "共同经历未召回")
  }
  for (const m of [main, bubble, reader]) {await m.flushMemoryPersist(); m.__resetMemorySessionForTest()}
  return {id, group: s.group, turns: s.turns, query: s.query, errors}
}
// Exercise real journal, organization, summary validation and trimming with a cited,
// extractive model stub. No labeled facts are returned by the stub.
const replayHistory = async trimHistory => {
  now = start
  const files = new Map(), messages = [], batches = []
  const settings = {...cfg, memoryRealtimeExtract: false, memoryLlmExtract: true, trimHistory}
  globalThis.window = {NoriChat: {
    readFile: name => files.get(name) ?? "",
    writeFile(name, text) {files.set(name, text); return "ok"},
    writeFileIfUnchanged(name, expected, text) {return (files.get(name) ?? "") === expected ? this.writeFile(name, text) : "conflict"},
    chat(_url, _key, _model, json) {
      const prompt = JSON.parse(json)[0].content
      const rows = [...prompt.matchAll(/^\[(\d+)\] 〔[^〕]+〕(用户|Nori): (.+)$/gm)]
      batches.push(rows.map(row => row[3]))
      const sample = rows.find(row => row[2] === "用户")
      const content = JSON.stringify({summary: [{refs: [Number(sample[1])], text: "用户提到" + sample[3]}], items: []})
      window.__noriChatRes(JSON.stringify({ok: true, content}))
    },
  }}
  const open = n => import(pathToFileURL(bundle).href + "?history=" + trimHistory + "-" + n)
  let client = await open(0)
  const special = new Map([[0, "我和你一起做完了阳台改造。"], [2, "今天我不想整理阳台。"],
    [4, "如果我和你一起完成了新年挑战就好了。"], [7, "我和你一起完成了火星旅行。"]])
  const topics = ["剪枝", "浇水", "观察花苞", "移栽小苗", "整理工具", "播种香草"]
  const verify = () => {
    const trimmed = JSON.parse(files.get("nori-diary-src.json") ?? "[]")
    const retained = client.loadChat(false).filter(x => !x.placeholder)
    const all = [...trimmed, ...retained]
    assert.deepEqual(all.map(x => [x.id, x.content]), messages.map(x => [x.id, x.content]))
    assert.equal(trimmed.length, trimHistory ? batches.length * 25 : 0)
    assert.deepEqual(batches.flat(), messages.slice(0, batches.length * 25).map(x => x.content))
    assert.ok(messages.length - batches.length * 25 <= 45)
    const contextIds = new Set(client.contextHistory(retained).map(x => x.id))
    assert.ok(messages.slice(batches.length * 25).every(x => contextIds.has(x.id)))
  }
  for (let i = 0; i < 300; i++) {
    now += 60000
    const action = topics[Math.floor(i / 2) % topics.length]
    const content = special.get(i) ?? (i % 2 ? "可以在日历上记录" + action + "的进度。" : "阳台园艺笔记第" + (i / 2 + 1) + "页写了" + action + "的方法。")
    const msg = client.createChatMessage(i % 2 ? "assistant" : "user", content)
    messages.push(msg)
    assert.ok(client.acceptChatMessage(msg))
    await client.organizeChatHistory(() => settings, () => true)
    verify()
    if (i === 149 || i === 299) {
      assert.ok(await client.flushMemoryPersist())
      client.__resetMemorySessionForTest()
      client = await open(i)
      verify()
    }
  }
  assert.equal(batches.length, 11)
  assert.equal(client.listAll().summaries.length, batches.length)
  const events = active(client)
  assert.equal(events.length, 2)
  assert.deepEqual(events.map(x => x.sourceMessages[0].id).sort(), [messages[0].id, messages[2].id].sort())
  assert.match(client.recallForQuery("阳台改造"), /一起做完了阳台改造/)
  now += 2 * day
  assert.doesNotMatch(client.recallForQuery("整理阳台"), /不想整理阳台/)
  assert.match(client.recallForQuery("阳台改造"), /一起做完了阳台改造/)
  const result = {trimHistory, messages: messages.length, batches: batches.length,
    buffered: JSON.parse(files.get("nori-diary-src.json") ?? "[]").length,
    retained: client.loadChat(false).filter(x => !x.placeholder).length}
  await client.flushMemoryPersist()
  client.__resetMemorySessionForTest()
  return result
}
const history = []
try {
  for (const [index, story] of stories.entries()) {
    const report = await run(story, index + 1)
    reports.push(report)
    if (report.errors.length) console.error("FAIL", report.id, report.group, report.turns.join(" / "), report.errors.join("、"))
    else console.log("PASS", report.id, report.group)
  }
  for (const trim of [true, false]) {
    const result = await replayHistory(trim)
    console.log("PASS 150 轮", result)
    history.push(result)
  }
} finally {Date.now = actualNow}
const groups = Object.groupBy(reports, r => r.group)
const scores = Object.fromEntries(Object.entries(groups).map(([key, rows]) =>
  [key, {passed: rows.filter(r => !r.errors.length).length, total: rows.length}]))
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex")
const output = path.join(dir, "report.json")
writeFileSync(output, JSON.stringify({corpus: hash(path.join(import.meta.dirname, "testing/memory-stories.mjs")),
  bundle: hash(bundle), scores, reports, history}, null, 2))
console.log(JSON.stringify(scores), output)
if (reports.some(r => r.errors.length)) process.exitCode = 1

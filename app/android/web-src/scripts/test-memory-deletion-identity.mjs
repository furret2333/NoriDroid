import assert from "node:assert/strict"
import {mkdtempSync, readFileSync, readdirSync} from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"

const root = path.resolve(import.meta.dirname, "..")
const output = mkdtempSync(path.join(root, "tmp-memcheck/_v363-deletion-identity-"))
const pkg = readdirSync(path.join(root, "node_modules/.pnpm")).find(x => x.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(root, "node_modules/.pnpm", pkg, "node_modules/esbuild/lib/main.js")))
await build({stdin: {contents: 'export * from "./src/services/memory/index"; export * from "./src/services/memory/core"; export * from "./src/services/memory/context"; export * from "./src/services/chat"; export * from "./src/services/nori-diary";', resolveDir: root},
  outfile: path.join(output, "test.mjs"), bundle: true, platform: "neutral", format: "esm", plugins: [{name: "raw", setup(b) {
    b.onResolve({filter: /\?raw$/}, a => ({path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: "raw"}))
    b.onLoad({filter: /./, namespace: "raw"}, a => ({loader: "text", contents: readFileSync(a.path, "utf8")}))
  }}]})
const files = new Map()
const bridge = {readFile: name => files.get(name) ?? "", writeFile: (name, raw) => {files.set(name, raw); return "ok"},
  writeFileIfUnchanged(name, expected, raw) {return (files.get(name) ?? "") === expected ? this.writeFile(name, raw) : "conflict"}}
const now = Date.now()
const source = (id, content = "我喜欢猫", ts = now - 1000) => ({id, role: "user", content, ts, utcOffsetMinutes: 480})
const item = (id, content = "我喜欢猫", message = source(`source-${id}`, content)) => ({id, content, type: "preference", importance: .8, confidence: .9,
  createdAt: now - 1000, updatedAt: now - 1000, lastAccessedAt: 0, accessCount: 0, tags: [], decayDays: null,
  sourceTs: message.ts, sourceMessages: [{id: message.id, ts: message.ts}]})
const seed = memories => files.set("memory.json", JSON.stringify({schemaVersion: 2, memories, summaries: [], blocks: [], deletedBin: [], tombstones: [], summarizedMsgCount: 0, trimmedMsgCount: 0}))
let passed = 0, failed = 0, seq = 0
async function test(name, fn) {
  files.clear(); seed([item("A")]); globalThis.window = {NoriChat: {...bridge}}
  const m = await import(`${pathToFileURL(path.join(output, "test.mjs"))}?${seq++}`)
  try {await fn(m); passed++; console.log(`PASS ${name}`)}
  catch (e) {failed++; console.error(`FAIL ${name}: ${e.stack}`)}
  finally {await m.flushMemoryPersist(); m.__resetMemorySessionForTest(); m.__resetDiaryCacheForTest(); m.flushChatPersist()}
}
const disk = () => JSON.parse(files.get("memory.json"))
const authorize = (m, message) => {
  // Consecutive deletion actions can advance past the current wall clock by a millisecond.
  const nextTs = () => Math.max(Date.now(), ...(disk().contentActions ?? []).map(action => action.at)) + 1
  const evidence = message ?? source("source-B", "记住：我喜欢猫", nextTs())
  return m.addMemoriesFromText(evidence.content, evidence)
}

for (const permanent of [false, true]) await test(`new authorization preserves old ${permanent ? "purged" : "deleted"} identity across merge and restart`, async m => {
  const stale = disk()
  assert.equal(m.deleteMemory("A"), true)
  if (permanent) assert.equal(m.deleteMemoryForever("A"), true)
  await m.flushMemoryPersist()
  assert.ok(authorize(m) > 0)
  await m.flushMemoryPersist(); m.reloadMemory()
  const current = disk()
  assert.equal(current.contentActions.find(x => x.id === "A")?.state, permanent ? "purged" : "deleted")
  assert.ok(current.tombstones.some(x => x.id === "A"))
  assert.equal(m.listDeletedMemories().some(x => x.id === "A"), !permanent)
  const fresh = m.listAll().memories.find(x => x.id !== "A")
  assert.ok(fresh); assert.ok(fresh.sourceMessages.some(x => x.id === "source-B"))
  assert.ok(m.materializeRecall(m.selectRecall("我喜欢什么动物")).ids.includes(fresh.id))
  for (const merged of [m.mergeStores(stale, current), m.mergeStores(current, stale)]) {
    assert.ok(!merged.memories.some(x => x.id === "A"))
    assert.ok(merged.memories.some(x => x.id === fresh.id))
    assert.equal(merged.contentActions.find(x => x.id === "A")?.state, permanent ? "purged" : "deleted")
  }
})
await test("replaying the old explicit source does not authorize a replacement", async m => {
  const original = source("source-A", "记住：我喜欢猫")
  seed([item("A", "我喜欢猫", original)])
  m.deleteMemory("A"); m.deleteMemoryForever("A"); await m.flushMemoryPersist()
  assert.equal(authorize(m, original), 0)
  assert.equal(m.listAll().memories.length, 0)
  assert.equal(disk().contentActions.find(x => x.id === "A")?.state, "purged")
})
await test("restoring A does not restore the separately purged B", async m => {
  m.deleteMemory("A"); await m.flushMemoryPersist()
  assert.ok(authorize(m) > 0)
  const b = m.listAll().memories.find(x => x.id !== "A").id
  assert.equal(m.deleteMemory(b), true); assert.equal(m.deleteMemoryForever(b), true)
  assert.equal(m.restoreDeletedMemory("A"), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.ok(m.listAll().memories.some(x => x.id === "A"))
  assert.ok(!m.listAll().memories.some(x => x.id === b))
  assert.equal(disk().contentActions.find(x => x.id === b)?.state, "purged")
})

for (const parts of [false, true]) await test(`deleted old ${parts ? "text parts" : "content"} cannot enter the actual API copy`, async m => {
  const old = source("source-A")
  if (parts) {old.content = "图片预览"; old.parts = [{type: "text", text: "我喜欢猫"}, {type: "image_url", image_url: {url: "data:image/png;base64,AA"}}]}
  const untouched = {id: "safe", role: "assistant", content: "第一行\n\n  第二行； 保留格式。", ts: now - 500}
  const current = source("current", "今天聊点什么", Date.now() + 1)
  const payload = [old, untouched, current]
  const saved = structuredClone(payload)
  m.deleteMemory("A"); await m.flushMemoryPersist()
  const options = m.memoryChatOptions(m.selectRecall(current.content), payload, false)
  const prepared = await options.prepareMessages()
  assert.ok(!prepared.some(x => x.id === old.id))
  assert.equal(prepared.find(x => x.id === "safe"), untouched)
  assert.equal(prepared.find(x => x.id === "current"), current)
  assert.deepEqual(payload, saved)
})
await test("a new same-text user statement is not globally erased", async m => {
  m.deleteMemory("A"); await m.flushMemoryPersist()
  const old = source("source-A")
  const newer = source("newer", "我喜欢猫", Date.now() + 10)
  const options = m.memoryChatOptions(m.selectRecall(newer.content), [old, newer], false)
  const prepared = await options.prepareMessages()
  assert.ok(!prepared.some(x => x.id === old.id))
  assert.equal(prepared.find(x => x.id === newer.id), newer)
})
await test("preparation rechecks a deletion accepted after selection", async m => {
  const old = source("source-A")
  const question = source("current", "说说我的喜好", Date.now() + 1)
  const options = m.memoryChatOptions(m.selectRecall(question.content), [old, question], false)
  m.deleteMemory("A"); await m.flushMemoryPersist()
  assert.ok(!(await options.prepareMessages()).some(x => x.id === old.id))
})
await test("a versioned source keeps the independent fact in the sent request after partial deletion", async m => {
  const old = source("two-facts", "我住杭州，也喜欢爵士乐。")
  seed([]); files.set("chat.json", JSON.stringify([old]))
  const chatBefore = files.get("chat.json")
  assert.equal(m.addMemoriesFromText(old.content, old), 2)
  const home = m.listAll().memories.find(record => record.content === "我住在杭州")
  assert.ok(home?.sourceMessages[0].ranges?.length)
  assert.equal(m.deleteMemory(home.id), true)
  assert.equal(m.deleteMemoryForever(home.id), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  const current = source("current", "把之前聊过的话题接下去", Date.now() + 10)
  const payload = [old, current]
  window.NoriChat.chat = (_base, _key, _model, json) => {
    const sent = JSON.parse(json)
    assert.ok(sent.some(message => message.role === "user" && message.content === "我喜欢爵士乐。"))
    assert.doesNotMatch(json, /杭州/)
    window.__noriChatRes('{"ok":true,"content":"好。"}')
  }
  const options = m.memoryChatOptions(m.selectRecall(current.content), payload, false)
  assert.equal((await m.sendChat("https://example.test", "key", "model", payload, false, options)).ok, true)
  assert.equal(m.memoryHistoryForAi([{...old, content: `${old.content} `}], true).length, 0)
  assert.equal(files.get("chat.json"), chatBefore)
})
await test("unmatched legacy formatting remains byte-for-byte intact", async m => {
  m.deleteMemory("A"); await m.flushMemoryPersist()
  const message = {role: "user", content: "  第一行\r\n\r\n第二行，第三段；第四段。  "}
  const options = m.memoryChatOptions(m.selectRecall("现在几点"), [message], false)
  assert.equal((await options.prepareMessages()).find(x => x.role === "user"), message)
})
await test("automatic extraction cannot inherit the new authorization", async m => {
  m.deleteMemory("A"); m.deleteMemoryForever("A"); await m.flushMemoryPersist()
  assert.equal(m.addMemoriesFromText("我喜欢猫", source("automatic", "我喜欢猫", Date.now() + 10)), 0)
  assert.equal(m.listAll().memories.length, 0)
})
await test("normal backup restore retains current purge constraints and unrelated facts", async m => {
  seed([item("A"), item("project", "我在做NoriDroid项目")])
  assert.equal(m.backupMemoryNow(), true)
  m.deleteMemory("A"); m.deleteMemoryForever("A"); await m.flushMemoryPersist()
  assert.equal(m.restoreMemoryBackup(), true)
  await m.flushMemoryPersist(); m.reloadMemory()
  assert.ok(!m.listAll().memories.some(x => x.id === "A"))
  assert.ok(m.listAll().memories.some(x => x.id === "project"))
  assert.equal(disk().contentActions.find(x => x.id === "A")?.state, "purged")
})
await test("clear and undo do not discard an earlier purge ledger", async m => {
  seed([item("A"), item("project", "我在做NoriDroid项目")])
  m.deleteMemory("A"); m.deleteMemoryForever("A"); await m.flushMemoryPersist()
  m.backupMemoryNow(); m.clearMemory(); await m.flushMemoryPersist()
  assert.equal(disk().contentActions.find(x => x.id === "A")?.state, "purged")
  assert.equal(m.restoreMemoryBackup(), true); await m.flushMemoryPersist()
  assert.equal(disk().contentActions.find(x => x.id === "A")?.state, "purged")
  assert.ok(m.listAll().memories.some(x => x.id === "project"))
})
await test("the transport receives the filtered copy while chat storage stays unchanged", async m => {
  const old = source("source-A")
  const current = source("current", "现在聊什么", Date.now() + 10)
  const original = JSON.stringify([old, current]); files.set("chat.json", original)
  m.deleteMemory("A"); await m.flushMemoryPersist()
  let actual
  window.NoriChat.chatStream = (_base, _key, _model, raw) => {
    actual = JSON.parse(raw)
    const done = window.__noriChatDone
    setTimeout(() => done('{"ok":true,"content":"你好"}'), 0)
  }
  const options = m.memoryChatOptions(m.selectRecall(current.content), [old, current], false)
  const outcome = await m.sendChatStream("https://example.invalid", "test-key", "test-model", [], {onDelta() {}, onDone() {}, onError() {}}, false, undefined, options)
  assert.equal(outcome.ok, true)
  assert.ok(!JSON.stringify(actual).includes("喜欢猫"))
  assert.equal(files.get("chat.json"), original)
})
await test("a manual change keeps old memory as history without sending its old source as current", async m => {
  const old = m.listAll().memories.find(entry => entry.id === "A")
  assert.equal(m.reviseMemory(old, "我现在喜欢养狗", true), true)
  await m.flushMemoryPersist()
  m.__resetMemorySessionForTest()
  assert.ok(m.listInvalidMemories().some(entry => entry.id === old.id))
  assert.ok(m.listAll().memories.some(entry => entry.content === "我现在喜欢养狗"))
  const fresh = source("fresh-source", "今天在做项目", Date.now() + 10)
  assert.deepEqual(m.memoryHistoryForAi([source("source-A"), fresh]), [fresh])
})
await test("undo clear after restart preserves older tombstones without a content ledger", async m => {
  seed([item("project", "我在做NoriDroid项目")])
  const legacy = disk(); legacy.tombstones = [{id: "legacy-purged", at: now - 500}]
  legacy.suppressedSummaryIds = ["old-summary"]; files.set("memory.json", JSON.stringify(legacy))
  m.backupMemoryNow(); m.clearMemory(); await m.flushMemoryPersist(); m.__resetMemorySessionForTest()
  assert.equal(m.restoreMemoryBackup(), true); await m.flushMemoryPersist()
  assert.ok(m.listAll().memories.some(x => x.id === "project"))
  assert.ok(disk().tombstones.some(x => x.id === "legacy-purged"))
  assert.ok(disk().suppressedSummaryIds.includes("old-summary"))
})
const diaryOutput = () => JSON.stringify({content: "今天聊了项目，安静地记下这段时间。", mood: "平静"})
for (const knownId of [true, false]) await test(`${knownId ? "known" : "legacy"} explicit remember source cannot bypass exclusion with an instruction prefix`, async m => {
  m.deleteMemory("A"); await m.flushMemoryPersist()
  const old = {role: "user", content: "请记住：我喜欢猫", ts: now - 1000, ...(knownId ? {id: "source-A"} : {})}
  assert.equal(m.memoryHistoryForAi([old]).length, 0)
})
await test("authorization for another fact cannot release deleted text in the same old message", async m => {
  m.deleteMemory("A"); await m.flushMemoryPersist()
  const saved = disk()
  saved.contentActions.push({id: "dog", key: m.memoryContentKey("我喜欢狗"), state: "authorized", at: now,
    sourceMessages: [{id: "mixed-source", ts: now - 1000}]})
  files.set("memory.json", JSON.stringify(saved))
  assert.equal(m.memoryHistoryForAi([source("mixed-source", "我喜欢猫。\n我喜欢狗。")]).length, 0)
})
await test("deletion of the queued current question fails explicitly instead of sending only system messages", async m => {
  const message = source("source-A")
  const options = m.memoryChatOptions(m.selectRecall(message.content), [message], false)
  m.deleteMemory("A"); await m.flushMemoryPersist()
  assert.throws(() => options.prepareMessages(), /当前消息.*已删除/)
})
const diarySources = (m, messages) => {
  files.set("chat.json", JSON.stringify(messages))
  assert.equal(m.bufferDiarySource(messages), true)
  return m.diaryDay(messages[0].ts)
}
await test("diary generation excludes deleted chat and buffered sources without rewriting originals", async m => {
  const messages = [source("source-A"), source("project-source", "我在做NoriDroid项目")]
  const date = diarySources(m, messages), chat = files.get("chat.json"), buffered = files.get("nori-diary-src.json")
  assert.equal(JSON.parse(buffered)[0].id, "source-A")
  m.deleteMemory("A"); await m.flushMemoryPersist()
  let material
  const r = await m.createDiaryDraft(date, async (_system, raw) => { material = raw; return diaryOutput() })
  assert.equal(r.code, "ok"); assert.ok(!material.includes("喜欢猫")); assert.ok(material.includes("NoriDroid"))
  assert.equal(r.draft.entry.sourceUserCount, 1)
  assert.equal(files.get("chat.json"), chat); assert.equal(files.get("nori-diary-src.json"), buffered)
})
await test("diary with no eligible user source never calls the model", async m => {
  const date = diarySources(m, [source("source-A")]); m.deleteMemory("A"); await m.flushMemoryPersist()
  let calls = 0
  const r = await m.createDiaryDraft(date, async () => {calls++; return diaryOutput()})
  assert.equal(r.code, "no_source"); assert.equal(calls, 0)
})
await test("diary dispatch preparation rechecks deletion while queued", async m => {
  const date = diarySources(m, [source("source-A"), source("project-source", "我在做NoriDroid项目")])
  let sent
  const r = await m.createDiaryDraft(date, async (_system, initial, prepare) => {
    assert.ok(initial.includes("喜欢猫")); m.deleteMemory("A"); await m.flushMemoryPersist()
    sent = prepare().material; return diaryOutput()
  })
  assert.equal(r.code, "ok"); assert.ok(!sent.includes("喜欢猫")); assert.equal(r.draft.entry.sourceUserCount, 1)
})
await test("diary output based on a source deleted during the request cannot become a draft", async m => {
  const date = diarySources(m, [source("source-A")])
  const r = await m.createDiaryDraft(date, async () => {m.deleteMemory("A"); await m.flushMemoryPersist(); return diaryOutput()})
  assert.equal(r.code, "conflict"); assert.equal(m.pendingDiaryDraft().draft, null); assert.equal(files.has("nori-diary.json"), false)
})
await test("a retained diary preview is rechecked before saving", async m => {
  const date = diarySources(m, [source("source-A")])
  const r = await m.createDiaryDraft(date, async () => diaryOutput()); assert.equal(r.code, "ok")
  m.deleteMemory("A"); await m.flushMemoryPersist()
  assert.equal(m.saveDiaryDraft(r.draft).code, "conflict"); assert.equal(files.has("nori-diary.json"), false)
})
await test("diary source merge preserves independent messages sharing a timestamp", async m => {
  const messages = [source("same-time-1", "第一件事"), source("same-time-2", "第二件事"),
    {role: "user", content: "旧格式甲", ts: now - 1000}, {role: "user", content: "旧格式乙", ts: now - 1000}]
  const date = diarySources(m, messages)
  assert.equal(m.diarySourceInfo(date).items.length, 4)
})
console.log(`RESULT ${passed} passed / ${failed} failed`)
if (failed) process.exitCode = 1

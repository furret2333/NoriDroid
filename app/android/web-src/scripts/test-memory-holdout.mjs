/** Offline diagnostic. --strict also fails on label disagreements. Harness errors always fail. */
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {holdout} from "./testing/memory-holdout.mjs"

const digest = input => createHash("sha256").update(input).digest("hex")
const separate = process.argv.includes("--unseen")
const cases = separate ? (await import("./testing/memory-unseen.mjs")).unseen : holdout
const corpus = digest(JSON.stringify(cases))
assert.equal(corpus, separate ? "f05eda29ce8d650788a6e1adc9288415c95284ec6480c6e7121f8526a25c5bf6"
  : "67c3238d9c9ea679c6e2bd1e2d3f22c5a91a7c7c5905d019f4e9233799bc91da", "Version changed labels independently")
assert.equal(new Set(cases.map(({id, ...row}) => JSON.stringify(row))).size, separate ? 48 : 200)
const root = path.resolve(import.meta.dirname, "..")
const dir = mkdtempSync(path.join(root, "tmp-memcheck/_v363-holdout-"))
const pkg = readdirSync(path.join(root, "node_modules/.pnpm")).find(x => x.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(root, "node_modules/.pnpm", pkg, "node_modules/esbuild/lib/main.js")))
const bundle = path.join(dir, "holdout.mjs")
await build({stdin: {contents: 'export * from "./src/services/memory"; export * from "./src/services/memory/context"; export * from "./src/services/chat"; export * from "./src/services/memory/core";', resolveDir: root},
  outfile: bundle, bundle: true, platform: "neutral", format: "esm", plugins: [{name: "raw", setup(b) {
    b.onResolve({filter: /\?raw$/}, a => ({path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: "raw"}))
    b.onLoad({filter: /./, namespace: "raw"}, a => ({loader: "text", contents: readFileSync(a.path, "utf8")}))
  }}]})

const actualNow = Date.now
let now = 0
Date.now = () => now
globalThis.fetch = () => {throw new Error("network disabled")}
const minute = 60000
const day = 1440 * minute
const run = async s => {
  const offset = s.offset ?? 480
  // Sunday evening for expiry checks, morning for day-long and open-ended limits.
  now = Date.parse(s.kind === "summary" ? "2026-10-11T23:57:00Z" :
    separate && s.kind === "change" ? "2026-10-07T10:00:00Z" : "2026-10-11T10:00:00Z") - offset * minute
  const files = new Map()
  const sent = []
  globalThis.window = {NoriChat: {
    readFile: name => files.get(name) ?? "",
    writeFile(name, text) {files.set(name, text); return "ok"},
    writeFileIfUnchanged(name, previous, text) {return this.readFile(name) === previous ? this.writeFile(name, text) : "conflict"},
    chat(_url, _key, _model, json) {
      sent.push(JSON.parse(json))
      window.__noriChatRes(JSON.stringify({ok: true, content: "收到。"}))
    },
  }}
  const m = await import(pathToFileURL(bundle).href + "?case=" + s.id)
  const user = (content, i) => ({role: "user", id: "original-" + i, content, ts: now - 10000 + i * 1000, utcOffsetMinutes: offset})
  const seed = memories => {
    files.set("memory.json", JSON.stringify({schemaVersion: 2, revision: 1, summaries: [], blocks: [], deletedBin: [],
      tombstones: [], summarizedMsgCount: 0, trimmedMsgCount: 0, memories}))
    m.reloadMemory()
  }
  const flush = async () => {assert.ok(await m.flushMemoryPersist()); m.reloadMemory()}
  const request = async (history = [], selection = m.selectRecall(s.query, history)) => {
    const input = [...history, {...user(s.query, 10), id: "ask"}]
    const n = sent.length
    const result = await m.sendChat("https://example.invalid", "fixture", "fixture", input, false,
      m.memoryChatOptions(selection, input, false))
    assert.ok(result.ok, result.message)
    assert.equal(sent.length, n + 1)
    assert.equal(sent.at(-1).at(-1).content, s.query)
    return sent.at(-1).slice(0, -1)
  }
  const checks = []
  const check = (name, text, required, forbidden) => {
    assert.ok(required.length + forbidden.length > 0)
    assert.ok([...required, ...forbidden].every(value => value && typeof value === "string"))
    checks.push({name, text, required, forbidden, hits: required.filter(x => text.includes(x)),
      missed: required.filter(x => !text.includes(x)), extra: forbidden.filter(x => text.includes(x))})
  }
  const joined = turns => turns.map(t => t.content).join("\n")
  try {
    if (s.kind === "reminder") {
      const past = now - 6 * day
      seed([{...m.makeMemoryItem({type: "project", content: s.goal, importance: .9, tags: ["goal"]}),
        id: "due", createdAt: past, updatedAt: past}])
      const prompt = async history => joined((await request(history)).filter(t => t.role === "system" && t.content.includes("【自然地关心】")))
      assert.ok((await prompt([])).includes(s.goal), "goal was not due before request")
      const history = s.turns.map(user)
      for (const row of history) assert.ok(m.acceptChatMessage(row))
      now = history[0].ts + s.minutes * minute
      check("reminder", await prompt(history), s.allow ? [s.goal] : [], s.allow ? [] : [s.goal])
    } else if (s.kind === "change") {
      const history = [user(s.first + "。", 0), user(s.later, 1)]
      now += (s.afterMinutes ?? 0) * minute
      const assess = (name, rows) => check(name, joined(rows),
        s.requireLater === false ? [s.first] : s.overturns ? [s.later] : [s.first, s.later],
        s.requireLater === false ? [s.later] : s.overturns ? [s.first] : [])
      assess("history", await request(history))
      m.addMemoriesFromText(history[0].content, history[0])
      await flush()
      const queued = m.selectRecall(s.query)
      assess("queued", await request(history, queued))
    } else if (s.kind === "people") {
      seed(s.facts.map((content, i) => ({...m.makeMemoryItem({content, type: "preference", importance: .9}), id: "p" + i})))
      check("subject", joined(await request()), s.expected ? [s.expected] : [], s.values.filter(x => x !== s.expected))
    } else if (s.kind === "summary") {
      const history = [...s.turns.map(user), ...Array.from({length: 20}, (_, i) => ({
        id: "assistant-" + i, role: "assistant", content: "继续聊吧", ts: now - 1000 + i, utcOffsetMinutes: offset,
      }))]
      const saved = await m.summarizeIfNeeded(history, async () => JSON.stringify({summary: s.summary, items: []}), true, true)
      assert.ok(saved, "organizer rejected fixture")
      await flush()
      const text = async () => joined((await request()).filter(t => t.role === "system" && t.content.includes("【历史总结】")))
      check("before", await text(), [s.expiredText, s.liveText], [])
      now += 4 * minute
      check("after", await text(), [s.liveText], [s.expiredText])
    } else if (s.kind === "deletion") {
      const rows = s.turns.map(user)
      for (const row of rows) m.addMemoriesFromText(row.content, row)
      await flush()
      const items = m.listAll().memories
      const victim = items.find(it => it.content.includes(s.removed))
      assert.ok(victim && items.some(it => it.id !== victim.id && it.content.includes(s.kept)), "two separate records required")
      if (s.restore) assert.ok(m.backupMemoryNow())
      const queued = m.selectRecall(s.query)
      assert.ok(m.deleteMemory(victim.id))
      await flush()
      check("pending", joined(await request(rows, queued)), [s.kept], [s.removed])
      if (s.restore) assert.ok(m.restoreMemoryBackup())
      await flush()
      check(s.restore ? "restore" : "reload", joined(await request(rows)), [s.kept], [s.removed])
    }
    assert.ok(checks.length)
    return {scenario: s, checks}
  } finally {
    await m.flushMemoryPersist()
    m.__resetMemorySessionForTest()
    m.flushChatPersist()
  }
}

const results = []
try {
  for (const row of cases) {
    try {results.push(await run(row))}
    catch (e) {results.push({scenario: row, error: e.stack, checks: []})}
  }
} finally {Date.now = actualNow}

const stats = rows => {
  const checks = rows.flatMap(row => row.checks)
  const count = name => checks.reduce((sum, c) => sum + c[name].length, 0)
  return {cases: rows.length, exact: rows.filter(r => !r.error && r.checks.every(c => !c.extra.length && !c.missed.length)).length,
    errors: rows.filter(r => !!r.error).length, checks: checks.length,
    required: count("required"), hits: count("hits"), missed: count("missed"), forbidden: count("forbidden"), extra: count("extra")}
}
const groups = Object.fromEntries(Object.entries(Object.groupBy(results, r => r.scenario.group)).map(([k, rows]) => [k, stats(rows)]))
const total = stats(results)
const report = path.join(dir, "report.json")
writeFileSync(report, JSON.stringify({corpus, sourceBundle: digest(readFileSync(bundle)), total, groups, results}, null, 2) + "\n")
console.table(groups)
console.log({total, corpus, report})
if (total.errors || (process.argv.includes("--strict") && total.exact !== total.cases)) process.exitCode = 1

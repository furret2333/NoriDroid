import {readdirSync} from "node:fs"
import assert from "node:assert/strict"
import {pathToFileURL} from "node:url"
import {mkdtemp, rm} from "node:fs/promises"
import {tmpdir} from "node:os"
import path from "node:path"
import {ref} from "vue"
const root = path.resolve(import.meta.dirname, "..")
const esbuildDir = readdirSync(path.join(root, "node_modules/.pnpm")).find(d => d.startsWith("esbuild@"))
const {build} = await import(pathToFileURL(path.join(root, "node_modules/.pnpm", esbuildDir, "node_modules/esbuild/lib/main.js")))
const dir = await mkdtemp(path.join(tmpdir(), "nori-focus-test-"))
try {
  const outfile = path.join(dir, "pomo.mjs")
  await build({entryPoints: ["src/services/pomodoro.ts"], outfile, bundle: true, format: "esm", platform: "node"})
  const p = await import(pathToFileURL(outfile))
  const cfg = p.normalizePomo({focusMin: Infinity, breakMin: -5, autoFocus: "false", notify: false, dailyGoal: 0, goal: "  阅读  ", longEvery: 0})
  assert.equal(cfg.focusMin, 25); assert.equal(cfg.breakMin, 1); assert.equal(cfg.autoFocus, false)
  assert.equal(cfg.notify, false); assert.equal(cfg.dailyGoal, 0); assert.equal(cfg.goal, "阅读"); assert.equal(cfg.longEvery, 2)
  console.log("PASS 配置类型、范围、零值与文本归一化")
  const before = {"2026-10-06": 60000}, at = new Date("2026-10-06T23:59:30").getTime()
  assert.deepEqual(p.projectLiveDays(before, at, 90000), {"2026-10-06": 90000, "2026-10-07": 60000})
  assert.deepEqual(before, {"2026-10-06": 60000})
  console.log("PASS 进行中时长跨午夜分摊且不修改账本")
  assert.equal(p.monthPercent(120, [{min: 0}, {min: 120}, {min: 240}]), 50)
  assert.equal(p.monthPercent(0, [{min: 0}]), 0)
  console.log("PASS 本月无数据时历史月份比例和全零空态")
  const stats = {v: 2, days: {"2001-01-01": {focusMin: 25, countUpMin: 5, done: 1, abort: 0}}}
  const raw = JSON.stringify({kind: "nori-pomodoro", version: 1, stats})
  assert.equal(p.parsePomoBackup(raw).minutes, 30)
  assert.equal(p.parsePomoBackup(raw).days, 1)
  for (const invalid of [raw.replace("2001-01-01", "2001-02-30"), raw.replace('"done":1', '"done":0.5'), raw.replace('"focusMin":25', '"focusMin":-25'), raw.replace('"version":1','"version":2')]) assert.throws(() => p.parsePomoBackup(invalid))
  assert.match(p.pomoCsv(stats), /2001-01-01,30.00,25.00,5.00,1,0/)
  const partial = p.parsePomoBackup(JSON.stringify({kind: "nori-pomodoro", version: 1, stats: {v: 2, days: {"2001-01-01": {done: 1}}}})).stats
  assert.match(p.pomoCsv(partial), /2001-01-01,0.00,0.00,0.00,1,0/)
  console.log("PASS 备份格式和数值校验、长期历史与 CSV 口径")
  // Exercise the production controller with a synchronous Android bridge and observable audio output.
  const controller = path.join(dir, "controller.cjs")
  await build({
    entryPoints: ["src/composables/usePomodoro.ts"], outfile: controller, bundle: true,
    format: "cjs", platform: "node", plugins: [{name: "room-fakes", setup(ctx) {
      ctx.onResolve({filter: /^\.\.\/services\/(tts|sfx|chat)$/}, args => ({path: args.path, namespace: "mock"}))
      ctx.onLoad({filter: /.*/, namespace: "mock"}, () => ({contents: [
        'export const readFileState = () => ({status: "missing"})',
        'export const playSfxFile = name => window.sounds.push(name)',
        'export const isTtsReady = () => true',
        'export const speak = (_, line) => window.sounds.push(line)',
      ].join("\n")}))
    }}],
  })
  const {usePomodoro} = (await import(pathToFileURL(controller))).default
  const none = () => {}
  const timers = new Set()
  const storage = new Map()
  globalThis.localStorage = {getItem: key => storage.get(key), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k)}
  globalThis.document = {hidden: false, querySelector: () => null}
  globalThis.window = {
    innerWidth: 400, innerHeight: 800, addEventListener: none, removeEventListener: none, sounds: [],
    setInterval, setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); timers.add(t); return t },
  }
  let inside = true
  const c = usePomodoro({cfg: {quietMode: "manual", quietOn: true}, panel: ref(""), showPanel: none,
    applyQuiet: none, persistSettings: () => "ok", studyOpen: () => inside})
  const commands = []
  let state = {phase: "idle", revision: 0, eventSeq: 0}
  let watermark = 0, unavailable = false, invalid = false
  const bridge = window.NoriChat = {
    pomoState: () => JSON.stringify(state),
    pomoDashboard: () => unavailable ? JSON.stringify({ok: false, message: "读取失败"}) :
      JSON.stringify({ok: true, state, stats: {v: 2, days: {}, lastEventSeq: watermark}, syncStatus: "pending"}),
    pomoStudyAction(kind, sessionId, rev) {
      commands.push([kind, sessionId, rev])
      if (invalid) return "invalid"
      if (rev !== state.revision || (kind === "start" ? state.phase !== "idle" : sessionId !== state.sessionId)) {
        return JSON.stringify({...state, conflict: true})
      }
      state.revision++
      if (kind === "start") Object.assign(state, {phase: "focus", sessionId: "A", paused: false, study: true, remainingMs: 300000, elapsedMs: 0, durationMs: 300000})
      if (kind === "pause" || kind === "resume") state.paused = kind === "pause"
      if (kind === "stop") {
        Object.assign(state, {phase: "idle", sessionId: "", paused: false, study: false, eventSeq: state.eventSeq + 1})
        return JSON.stringify({...state, endedPhase: "focus", endedStudy: true, elapsedMs: 42600})
      }
      return JSON.stringify(state)
    },
  }
  try {
    c.pomoCfg.feedback = "character"
    c.pomoCfg.goal = "原目标"
    c.pomoCfg.cycleEnabled = true
    const original = JSON.stringify(c.pomoCfg)
    c.studyAction("refresh")
    const atStart = c.pomo.value
    c.studyAction("start", atStart)
    assert.equal(c.pomoFmt.value, "05:00")
    c.studyAction("start", atStart)
    assert.match(c.studyMessage.value, /已变化/)
    assert.equal(c.pomo.value.revision, 1)
    const stale = c.pomo.value
    c.studyAction("pause")
    assert.equal(c.pomo.value.paused, true)
    c.studyAction("stop", stale)
    assert.equal(c.pomo.value.phase, "focus")
    c.studyAction("resume")
    assert.deepEqual(commands.at(-1), ["resume", "A", 2])
    assert.equal(c.pomoFocusMuteOn.value, true)
    assert.equal(c.focusHintFresh(), false)
    assert.deepEqual(window.sounds, [])
    console.log("PASS 单次五分钟的原生快照、双击和过期停止保护")
    unavailable = true
    c.studyAction("stop")
    assert.match(c.studyMessage.value, /统计待更新/)
    assert.equal(c.pomoFocusMuteOn.value, false)
    assert.equal(storage.has("pomo_focus_mute_snapshot"), false)
    unavailable = false
    c.studyAction("refresh")
    assert.doesNotMatch(c.studyMessage.value, /已记录/)
    watermark = state.eventSeq
    c.studyAction("refresh")
    assert.equal(c.studyMessage.value, "已记录 42 秒")
    assert.equal(commands.filter(a => a[0] === "stop").length, 2)
    assert.equal(c.pomoStats.total, undefined)
    assert.equal(JSON.stringify(c.pomoCfg), original)
    console.log("PASS 私有账本待更新只刷新，按秒确认，保留原偏好且不延长静音")
    c.studyAction("start")
    inside = false
    c.pomoAction("pause")
    assert.equal(c.pomo.value.paused, true)
    c.studyAction("resume")
    Object.assign(state, {phase: "idle", study: false, revision: state.revision + 1, eventSeq: 2})
    watermark = 2
    window.__noriPomoEvent(JSON.stringify({type:"end", reason:"complete", seq:2, study:true, elapsedMs:300000, phase:"focus"}))
    assert.equal(c.studyMessage.value, "已记录 5 分钟")
    inside = true
    window.__noriPomoEvent(JSON.stringify({type:"end", reason:"complete", seq:3, elapsedMs:1500000, phase:"focus"}))
    assert.deepEqual(window.sounds, [])
    invalid = true
    c.studyAction("start")
    assert.match(c.studyMessage.value, /未确认/)
    delete bridge.pomoStudyAction
    c.studyAction("refresh")
    assert.equal(c.studyReady.value, false)
    console.log("PASS 普通面板控制单次、跨页面到点静默与旧桥回退")
    inside = false
    state = {phase: "focus", sessionId: "normal", revision: 10, eventSeq: 3, paused: true}
    bridge.pomoStop = () => {
      state = {phase: "idle", revision: 11, eventSeq: 4}
      return JSON.stringify({...state, endedPhase: "focus", elapsedMs: 27770})
    }
    c.pomoRefresh()
    c.pomoBusy.value = false
    watermark = 4
    c.pomoAction("stop")
    assert.match(c.pomoMessage.value, /本段 27 秒 已记录/)
    assert.deepEqual(window.sounds, [])
    assert.equal(JSON.parse(storage.get("pomo_focus_mute_snapshot")).stage, "sulk")
    state = {phase: "focus", sessionId: "normal2", revision: 12, eventSeq: 4, paused: true}
    c.pomoRefresh()
    c.pomoBusy.value = false
    unavailable = true
    c.pomoAction("stop")
    assert.match(c.pomoMessage.value, /统计待更新/)
    assert.doesNotMatch(c.pomoMessage.value, /已记录/)
    console.log("PASS 普通番茄提前结束按秒反馈、沿用静音设置、统计异常不报成功")
  } finally {
    c.disposePomodoro()
    for (const t of timers) clearTimeout(t)
  }
  console.log("8/8 groups passed")
} finally { await rm(dir, {recursive: true, force: true}) }

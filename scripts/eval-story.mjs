// 故事环节 UI 评测：在真实浏览器里跑三件事——字幕逐句、选项时序、叫停。
// 用法：先启动 Edge --remote-debugging-port=9333 --autoplay-policy=no-user-gesture-required
//       node scripts/eval-story.mjs
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

const CDP = process.env.CDP_URL || 'http://127.0.0.1:9333'
const BASE = process.env.QI_QI_BASE || 'http://127.0.0.1:5288'
const STORY_FILE = 'data/stories.json'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const backup = existsSync(STORY_FILE) ? readFileSync(STORY_FILE) : null
const restore = () => {
  if (backup) writeFileSync(STORY_FILE, backup)
  else if (existsSync(STORY_FILE)) { try { unlinkSync(STORY_FILE) } catch {} }
}
if (existsSync(STORY_FILE)) unlinkSync(STORY_FILE)

let ws, id = 0
const pending = new Map()
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id
    pending.set(n, { resolve, reject })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
}
ws = new WebSocket((await (await fetch(CDP + '/json/list')).json()).find(i => i.type === 'page' && String(i.url).includes('5288')).webSocketDebuggerUrl)
ws.on('message', d => {
  const m = JSON.parse(d.toString())
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result) }
})
await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
await call('Page.enable')
await call('Runtime.enable')

const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''))
  return r.result.value
}
const snapshot = async () => JSON.parse(await ev(`JSON.stringify((() => {
  const el = document.getElementById('final-answer')
  const choices = document.getElementById('story-choices')
  const a = window.__qiqi
  const sources = a.audio.sources ? a.audio.sources.size : 0
  const audioBusy = sources > 0 || Boolean(a.audio.ctx && a.audio.nextTime > a.audio.ctx.currentTime + 0.05)
  return {
    caption: el ? el.textContent : '',
    mode: el ? el.dataset.mode : '',
    options: choices ? !choices.hidden : false,
    optionCount: document.querySelectorAll('.story-choice').length,
    speaking: Boolean(a.state.speaking),
    ttsBusy: Boolean(a.tts.busy),
    sources,
    audioBusy,
    full: a.state.current ? a.state.current.text : '',
    user: a.state.currentUser ? a.state.currentUser.text : '',
    voiceMode: a.state.voiceMode,
    ctx: a.audio.ctx ? a.audio.ctx.state : 'none'
  }
})())`))

async function waitFor(predicate, timeout = 30000, label = '') {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    last = await snapshot()
    if (predicate(last)) return last
    await sleep(120)
  }
  throw new Error('waitFor timeout: ' + label + ' last=' + JSON.stringify(last))
}

async function reload() {
  await call('Page.navigate', { url: BASE + '/' })
  const readyStart = Date.now()
  while (Date.now() - readyStart < 15000) {
    const has = await ev("Boolean(window.__qiqi && window.__qiqi.state)")
    if (has) break
    await sleep(150)
  }
  await sleep(400)
  // 等 WS ready
  const start = Date.now()
  while (Date.now() - start < 15000) {
    const ready = await ev("Boolean(window.__qiqi && window.__qiqi.state.ws && window.__qiqi.state.ws.readyState === 1)")
    if (ready) {
      // 每次评测都从干净会话开始，避免连续跑撞上 10 分钟 30 轮限流
      try { await ev("window.__qiqi.state.ws.send(JSON.stringify({ type: 'reset' }))") } catch {}
      await sleep(250)
      return
    }
    await sleep(150)
  }
  throw new Error('ws not ready')
}

async function send(text) {
  await ev('window.__qiqi.sendUserText(' + JSON.stringify(text) + ')')
}

async function clickFirstChoice() {
  return ev("(() => { const b = document.querySelector('.story-choice'); if (!b) return false; b.click(); return true })()")
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : ''))
}

try {
  // ── 场景 1：菜单选项不能在音频还在播时出现 ─────────────────────
  await reload()
  await send('讲个故事')
  let sawOptions = false
  let violations = 0
  let samples = 0
  const t1 = Date.now()
  while (Date.now() - t1 < 45000) {
    const s = await snapshot()
    samples += 1
    if (s.options && (s.audioBusy || s.ttsBusy)) violations += 1
    if (s.options) { sawOptions = true; break }
    await sleep(120)
  }
  record('菜单选项最终出现', sawOptions, 'samples=' + samples)
  record('菜单选项不在播放中提前出现', violations === 0, 'violations=' + violations)

  // ── 场景 2：选一个系列，字幕逐句、选项等念完 ────────────────────
  await clickFirstChoice()
  const t2 = Date.now()
  let fullAtStart = null
  let firstCaption = ''
  let sawFullEarly = false
  let optViolations = 0
  let chapterSeen = false
  let optSeen = false
  const samples2 = []
  while (Date.now() - t2 < 60000) {
    const s = await snapshot()
    samples2.push(s)
    if (!chapterSeen && s.full && s.full.length >= 80) chapterSeen = true
    if (chapterSeen && s.caption) {
      if (!firstCaption) firstCaption = s.caption
      if (s.full.length > 40 && s.caption.length >= s.full.length) sawFullEarly = true
    }
    if (s.options && (s.audioBusy || s.ttsBusy)) optViolations += 1
    if (s.options) { optSeen = true; break }
    await sleep(120)
  }
  record('章节正文出现', chapterSeen, 'len=' + (samples2.at(-1)?.full?.length || 0))
  record('第一句字幕不是整段全文', Boolean(firstCaption) && !sawFullEarly, 'first="' + firstCaption.slice(0, 30) + '"')
  record('章节选项最终出现', optSeen)
  record('章节选项不在播放中提前出现', optViolations === 0, 'violations=' + optViolations)

  // ── 场景 3：播放中说「我不想听故事了」必须停 ────────────────────
  await send('接着讲')
  await waitFor(s => s.speaking || s.audioBusy, 20000, 'story speaking before stop')
  await ev("window.__qiqi.voice.handleWakePartial('我不想听故事了')")
  const stopped = await waitFor(s => !s.speaking && !s.audioBusy && s.sources === 0, 4000, 'audio stopped')
  record('说停后音频立即停', Boolean(stopped), 'sources=' + stopped.sources)
  const replied = await waitFor(s => /不讲故事|想玩点什么/.test(s.full || s.caption || ''), 12000, 'stop reply')
  record('停后有收尾话术', Boolean(replied), (replied.full || replied.caption).slice(0, 40))

  // ── 场景 4：说「停一下」本地收尾，不再往下讲 ────────────────────
  await send('接着讲')
  await waitFor(s => s.speaking || s.audioBusy, 20000, 'speaking again')
  const beforeText = await ev("window.__qiqi.state.current ? window.__qiqi.state.current.text : ''")
  await ev("window.__qiqi.voice.handleWakePartial('停一下')")
  const local = await waitFor(s => /停下/.test(s.caption || '') || (!s.speaking && !s.audioBusy), 4000, 'local stop')
  await sleep(1500)
  const after = await snapshot()
  record('「停一下」本地收尾', Boolean(local), 'caption=' + (local.caption || '').slice(0, 20))
  record('「停一下」后没有继续讲', after.full === beforeText || !after.speaking, 'speaking=' + after.speaking)
} catch (error) {
  record('评测执行', false, error.message)
} finally {
  restore()
  ws.close()
}

const failed = results.filter(r => !r.ok)
console.log('\nSUMMARY ' + JSON.stringify({ total: results.length, failed: failed.length, cases: results.map(r => ({ name: r.name, ok: r.ok })) }))
process.exit(failed.length ? 1 : 0)

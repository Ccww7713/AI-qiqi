// 聊天环节 UI 评测：慢节奏断句、回答后能接着说、安静后主动拉回、再沉默才关麦。
// 用法：Edge 开 --remote-debugging-port=9333 --autoplay-policy=no-user-gesture-required
//       node scripts/eval-chat.mjs
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9333'
const BASE = process.env.QI_QI_BASE || 'http://127.0.0.1:5288'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const errors = []
const list = await (await fetch(CDP + '/json/list')).json()
const target = list.find(i => i.type === 'page' && String(i.url).includes('5288'))
if (!target) throw new Error('no page target')
const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id
    pending.set(n, { resolve, reject })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
}
ws.on('message', d => {
  const m = JSON.parse(d.toString())
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails
    errors.push((d.exception && (d.exception.description || d.exception.value)) || d.text)
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    errors.push(m.params.args.map(a => a.value || a.description || '').join(' '))
  }
})
await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
await call('Runtime.enable')

const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''))
  return r.result.value
}
const snap = async () => JSON.parse(await ev(`JSON.stringify((() => {
  const q = window.__qiqi
  return {
    vadSilence: q.voice.vad ? q.voice.vad.silenceMs : null,
    vadMax: q.voice.vad ? q.voice.vad.maxSpeechMs : null,
    followupMs: q.voice.followupMs,
    mode: q.state.voiceMode,
    speaking: Boolean(q.state.speaking),
    ttsBusy: Boolean(q.tts.busy),
    text: q.state.current ? q.state.current.text : '',
    user: q.state.currentUser ? q.state.currentUser.text : '',
    caption: document.getElementById('final-answer').textContent,
    nudges: q.state.followupNudges || 0,
    ctx: q.audio.ctx ? q.audio.ctx.state : 'none'
  }
})())`))
async function waitFor(pred, timeout = 30000, label = '') {
  const start = Date.now(); let last
  while (Date.now() - start < timeout) {
    last = await snap()
    if (pred(last)) return last
    await sleep(150)
  }
  throw new Error('timeout: ' + label + ' last=' + JSON.stringify(last))
}
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }

try {
  await call('Page.navigate', { url: BASE + '/' })
  for (let i = 0; i < 100; i++) { if (await ev("Boolean(window.__qiqi && window.__qiqi.state)")) break; await sleep(150) }
  await sleep(600)
  await ev("window.__qiqi.state.ws.send(JSON.stringify({ type: 'reset' }))")
  await sleep(300)
  errors.length = 0

  const cfg = await snap()
  record('慢节奏断句已生效', cfg.vadSilence === 3200 && cfg.vadMax === 20000, 'silence=' + cfg.vadSilence + ' max=' + cfg.vadMax)
  record('追问窗口是 8 秒', cfg.followupMs === 8000, String(cfg.followupMs))

  // 一句普通聊天，等说完、进入追问
  await ev("window.__qiqi.sendUserText('讲个笑话吧')")
  const first = await waitFor(s => s.text.length > 5 && s.mode === 'followup' && !s.ttsBusy, 30000, 'first reply + followup')
  record('聊天能正常回答', Boolean(first.text), first.text.slice(0, 30))

  // 不喊唤醒词，直接接着说
  await ev("window.__qiqi.voice.handleFinal('再来一个')")
  const next = await waitFor(s => s.user === '再来一个', 5000, 'follow-up without wake')
  record('回答后能直接接着说（不用唤醒词）', next.user === '再来一个')
  const second = await waitFor(s => s.text && s.text !== first.text && s.mode === 'followup' && !s.ttsBusy, 60000, 'second reply + followup')
  record('第二句也有回答', Boolean(second.text), second.text.slice(0, 30))

  // 安静等待：应该先主动问「还在吗」，而不是直接关麦
  const nudge = await waitFor(s => /还在吗/.test(s.caption), 14000, 'follow-up nudge')
  record('安静后会主动拉回孩子', Boolean(nudge), nudge.caption.slice(0, 30))
  record('拉回时没有直接关麦', nudge.mode !== 'waking', 'mode=' + nudge.mode)

  // 拉回后一直不回复：才关麦（回到唤醒词模式）
  const closed = await waitFor(s => s.mode === 'waking', 20000, 'close after nudge')
  record('再没回应才关闭识别', closed.mode === 'waking')
  record('没有反复追问', closed.nudges <= 1, 'nudges=' + closed.nudges)

  record('控制台无异常', errors.length === 0, errors.slice(0, 3).join(' | '))
} catch (error) {
  record('评测执行', false, error.message)
} finally {
  ws.close()
  const failed = results.filter(r => !r.ok)
  console.log('\nSUMMARY ' + JSON.stringify({ total: results.length, failed: failed.length, cases: results.map(r => ({ name: r.name, ok: r.ok })) }))
  process.exit(failed.length ? 1 : 0)
}

// 休眠/唤醒评测：睡醒后必须是全新界面，不残留字幕、播放器、故事选项。
// 用法：Edge 开 --remote-debugging-port=9333 --autoplay-policy=no-user-gesture-required
//       node scripts/eval-sleep.mjs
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
    const d2 = m.params.exceptionDetails
    errors.push((d2.exception && (d2.exception.description || d2.exception.value)) || d2.text)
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
  const stage = document.getElementById('stage-media')
  return {
    sleeping: Boolean(q.state.sleeping),
    overlay: !document.getElementById('sleep-overlay').hidden,
    current: q.state.current ? { text: q.state.current.text, media: q.state.current.media.length } : null,
    caption: document.getElementById('final-answer').textContent,
    player: Boolean(document.querySelector('.music-player')),
    stageHidden: stage ? stage.hidden : true,
    options: !document.getElementById('story-choices').hidden,
    mode: q.state.voiceMode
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

  // 1) 音乐播放器 + 字幕，睡一觉再回来
  await ev("window.__qiqi.sendUserText('唱首小星星')")
  const before = await waitFor(s => s.player && /找到啦/.test(s.caption), 40000, 'music player before sleep')
  record('睡前有播放器和字幕', before.player && Boolean(before.caption), before.caption.slice(0, 20))
  await ev("window.__qiqi.doSleep()")
  await waitFor(s => s.overlay === true, 4000, 'sleep overlay')
  record('休眠后盖住界面', true)
  await ev("window.__qiqi.doWake()")
  await waitFor(s => s.sleeping === false && s.overlay === false, 8000, 'wake')
  await sleep(600)
  const after = await snap()
  record('睡醒后不再显示上一轮字幕', !/小星星|找到啦/.test(after.caption), after.caption.slice(0, 20))
  record('睡醒后字幕是新问候', after.caption === '我在呀。', after.caption)
  record('睡醒后没有旧播放器', after.player === false)
  record('睡醒后舞台是空的', after.stageHidden === true)
  record('睡醒后没有旧会话内容', after.current === null)

  // 2) 故事选项：睡醒后不能还挂着选项
  await ev("window.__qiqi.sendUserText('讲个故事')")
  const opts = await waitFor(s => s.options === true, 45000, 'story options before sleep')
  record('睡前有故事选项', opts.options === true)
  await ev("window.__qiqi.doSleep()")
  await waitFor(s => s.overlay === true, 4000, 'sleep overlay 2')
  await ev("window.__qiqi.doWake()")
  await waitFor(s => s.sleeping === false && s.overlay === false, 8000, 'wake 2')
  await sleep(400)
  const after2 = await snap()
  record('睡醒后故事选项消失', after2.options === false)
  record('睡醒后仍是空舞台', after2.current === null && after2.stageHidden === true)

  // 3) 用唤醒词醒：也走同一套清理
  await ev("window.__qiqi.sendUserText('讲个笑话')")
  await waitFor(s => s.current && s.current.text.length > 5, 30000, 'joke before sleep')
  await ev("window.__qiqi.doSleep()")
  await waitFor(s => s.overlay === true, 4000, 'sleep overlay 3')
  await ev("window.__qiqi.handleWake()")
  await waitFor(s => s.sleeping === false && s.overlay === false, 8000, 'wake word')
  await sleep(400)
  const after3 = await snap()
  record('唤醒词醒来也是新界面', after3.current === null && after3.caption === '我在呀。' && after3.player === false, after3.caption)

  // 4) 讲到一半就睡：打断后的残留也不能带回新界面
  await ev("window.__qiqi.sendUserText('讲个长一点的故事')")
  await waitFor(s => s.current && s.current.text.length > 10, 30000, 'long turn before sleep')
  await ev("window.__qiqi.doSleep()")
  await sleep(1200)
  await ev("window.__qiqi.doWake()")
  await waitFor(s => s.sleeping === false && s.overlay === false, 8000, 'wake 3')
  await sleep(400)
  const after4 = await snap()
  record('讲到一半休眠再醒也不残留', after4.current === null && after4.caption === '我在呀。' && after4.stageHidden === true, after4.caption)

  record('控制台无异常', errors.length === 0, errors.slice(0, 3).join(' | '))
} catch (error) {
  record('评测执行', false, error.message)
} finally {
  ws.close()
  const failed = results.filter(r => !r.ok)
  console.log('\nSUMMARY ' + JSON.stringify({ total: results.length, failed: failed.length, cases: results.map(r => ({ name: r.name, ok: r.ok })) }))
  process.exit(failed.length ? 1 : 0)
}

// 音乐环节 UI 评测：先说完再放歌、播放器、暂停键、语音叫停/换一首。
// 用法：Edge 开 --remote-debugging-port=9333 --autoplay-policy=no-user-gesture-required
//       node scripts/eval-music.mjs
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
  const player = document.querySelector('.music-player')
  const btn = document.querySelector('.music-toggle')
  const disc = document.querySelector('.music-disc')
  const track = (q.state.current?.media || []).filter(m => m.kind === 'music').map(m => m.track).filter(Boolean).at(-1) || null
  const el = q.audio.musicEl
  return {
    music: Boolean(track),
    track,
    el: Boolean(el),
    paused: el ? el.paused : null,
    playing: Boolean(el && !el.paused),
    sources: q.audio.sources ? q.audio.sources.size : 0,
    ttsBusy: Boolean(q.tts.busy),
    speaking: Boolean(q.state.speaking),
    voiceMode: q.state.voiceMode,
    text: q.state.current ? q.state.current.text : '',
    caption: document.getElementById('final-answer').textContent,
    player: Boolean(player),
    playerState: player ? player.dataset.state : '',
    dataPlaying: player ? player.dataset.playing : '',
    title: player ? (player.querySelector('.music-title')?.textContent || '') : '',
    status: player ? (player.querySelector('.music-status')?.textContent || '') : '',
    hasButton: Boolean(btn),
    btnText: btn ? btn.textContent : '',
    anim: disc ? getComputedStyle(disc).animationPlayState : ''
  }
})())`))
async function waitFor(pred, timeout = 30000, label = '') {
  const start = Date.now(); let last
  while (Date.now() - start < timeout) {
    last = await snap()
    if (pred(last)) return last
    await sleep(120)
  }
  throw new Error('timeout: ' + label + ' last=' + JSON.stringify(last))
}
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }

try {
  // 干净会话 + 打开页面
  await call('Page.navigate', { url: BASE + '/' })
  for (let i = 0; i < 100; i++) { if (await ev("Boolean(window.__qiqi && window.__qiqi.state)")) break; await sleep(150) }
  await sleep(600)
  await ev("window.__qiqi.state.ws.send(JSON.stringify({ type: 'reset' }))")
  await sleep(300)
  errors.length = 0

  // 1) 点歌：模板话术 + 说完才放
  await ev("window.__qiqi.sendUserText('唱首小星星')")
  const media = await waitFor(s => s.music, 30000, 'music media')
  record('找到歌', Boolean(media.track?.title), media.track?.title || '')
  const started = await waitFor(s => s.playing, 40000, 'music starts')
  record('音乐开始前衔接话术已说完', !started.ttsBusy && started.sources === 0, 'ttsBusy=' + started.ttsBusy + ' sources=' + started.sources)
  record('衔接话术是模板', /找到啦/.test(media.text), media.text.slice(0, 40))
  record('播放器出现', started.player && started.dataPlaying === '1', 'state=' + started.playerState)
  record('播放器显示歌名', Boolean(started.title) && started.title.includes('小星星'), started.title)
  record('唱片在转', started.anim === 'running', started.anim)

  // 2) 暂停键
  await ev("document.getElementById('final-answer').textContent = ''")
  await ev("document.querySelector('.music-toggle').click()")
  const paused = await waitFor(s => s.paused === true, 4000, 'pause')
  record('暂停键能停音乐', paused.paused === true, 'status=' + paused.status)
  record('暂停后唱片停转', paused.dataPlaying === '0', 'anim=' + paused.anim)
  const asked = await waitFor(s => /想换一首|玩点别的/.test(s.caption), 8000, 'pause prompt')
  record('暂停后询问意图', Boolean(asked), asked.caption.slice(0, 30))

  // 3) 继续播放
  await ev("document.querySelector('.music-toggle').click()")
  const resumed = await waitFor(s => s.playing, 5000, 'resume')
  record('能继续播放', resumed.playing === true)

  // 3b) 暂停后说「继续」：本地续播，不再炸一轮模型
  await ev("document.getElementById('final-answer').textContent = ''")
  await ev("document.querySelector('.music-toggle').click()")
  await waitFor(s => s.paused === true, 4000, 'pause before resume word')
  await waitFor(s => s.voiceMode === 'followup' || s.voiceMode === 'listening', 12000, 'followup after pause prompt')
  await ev("window.__qiqi.handleCommand('继续')")
  const byWord = await waitFor(s => s.playing, 4000, 'resume by word')
  record('暂停后说「继续」能续播', byWord.playing === true)

  // 4) 语音「我不想听了」→ 暂停 + 询问
  // 30 秒试听片段可能已经放完，先从头重放，保证在播。
  await ev("window.__qiqi.playMusic(window.__qiqi.state.musicTrack)")
  await waitFor(s => s.playing, 6000, 'restart for voice test')
  await waitFor(s => s.voiceMode === 'speaking', 4000, 'barge window')
  await ev("document.getElementById('final-answer').textContent = ''")
  await ev("window.__qiqi.voice.handleWakePartial('我不想听了')")
  const vp = await waitFor(s => s.paused === true, 4000, 'voice pause')
  record('说「我不想听了」会暂停', vp.paused === true)
  const vpAsk = await waitFor(s => /想换一首|玩点别的/.test(s.caption), 8000, 'voice pause prompt')
  record('语音暂停后询问意图', Boolean(vpAsk), vpAsk.caption.slice(0, 30))

  // 5) 语音「换一首歌」→ 先暂停
  await ev("window.__qiqi.playMusic(window.__qiqi.state.musicTrack)")
  await waitFor(s => s.playing, 6000, 'resume again')
  await waitFor(s => s.voiceMode === 'speaking', 4000, 'barge window 2')
  await ev("document.getElementById('final-answer').textContent = ''")
  await ev("window.__qiqi.voice.handleWakePartial('换一首歌')")
  const sp = await waitFor(s => s.paused === true, 4000, 'switch pause')
  record('说「换一首歌」先暂停', sp.paused === true)
  const spAsk = await waitFor(s => /想换一首|玩点别的/.test(s.caption), 8000, 'switch prompt')
  record('换歌前先问意图', Boolean(spAsk), spAsk.caption.slice(0, 30))

  // 6) 暂停后说「换一首」：先问歌名，不乱挑
  await waitFor(s => s.voiceMode === 'followup' || s.voiceMode === 'listening', 12000, 'followup after switch prompt')
  await ev("document.getElementById('final-answer').textContent = ''")
  await ev("window.__qiqi.handleCommand('换一首歌')")
  const nextAsk = await waitFor(s => /想听什么歌/.test(s.caption), 6000, 'ask song name')
  record('暂停后换歌先问歌名', Boolean(nextAsk) && nextAsk.paused === true, nextAsk.caption.slice(0, 30))

  // 7) 语音「暂停」
  await ev("window.__qiqi.playMusic(window.__qiqi.state.musicTrack)")
  await waitFor(s => s.playing, 6000, 'restart for pause word')
  await waitFor(s => s.voiceMode === 'speaking', 4000, 'barge window 3')
  await ev("window.__qiqi.voice.handleWakePartial('暂停')")
  const pz = await waitFor(s => s.paused === true, 4000, 'pause word')
  record('说「暂停」会暂停', pz.paused === true)

  // 8) 播完：状态与按钮
  await ev("window.__qiqi.playMusic(window.__qiqi.state.musicTrack)")
  await waitFor(s => s.playing, 6000, 'restart for end test')
  await ev("(() => { const el = window.__qiqi.audio.musicEl; if (!el) return; el.currentTime = Math.max(0, (el.duration || 0) - 0.2) })()")
  const ended = await waitFor(s => s.status === '播完啦' || s.paused === null, 8000, 'song ended')
  record('播完后状态正确', ended.status === '播完啦', ended.status + ' / ' + ended.btnText)

  record('控制台无异常', errors.length === 0, errors.slice(0, 3).join(' | '))
} catch (error) {
  record('评测执行', false, error.message)
} finally {
  ws.close()
  const failed = results.filter(r => !r.ok)
  console.log('\nSUMMARY ' + JSON.stringify({ total: results.length, failed: failed.length, cases: results.map(r => ({ name: r.name, ok: r.ok })) }))
  process.exit(failed.length ? 1 : 0)
}

// 验收探针：一条连接、一串话（用 | 分隔），实时打印服务端事件流（含导演 plan）。
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { WebSocket } = require('../vendor/ws')

const url = process.env.QI_QI_WS || 'ws://127.0.0.1:5299/ws'
const texts = String(process.argv[2] || '猜个谜语').split('|').map(s => s.trim()).filter(Boolean)
const mode = process.argv[3] || 'director'
let turn = 0
const ws = new WebSocket(url)
const t0 = Date.now()

function short(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  return s && s.length > 80 ? s.slice(0, 80) + '…' : s
}

function line(m) {
  let detail = ''
  if (m.type === 'plan') detail = m.plan.kind + ' / ' + m.plan.reason + ' / ' + short(m.plan.params)
  else if (m.type === 'assistant_done') detail = short(m.text)
  else if (m.type === 'speak') detail = short(m.text)
  else if (m.type === 'media') detail = m.kind + ' ' + short(m.url || m.track?.name || '')
  else if (m.type === 'trip') detail = JSON.stringify(m.trip)
  else if (m.type === 'error') detail = short(m.friendly || m.code)
  else if (m.type === 'notice') detail = m.level + ' ' + short(m.text)
  else if (m.type === 'ready') detail = 'mode=' + m.mode
  if (!detail && !['plan', 'assistant_done', 'speak', 'media', 'trip', 'error', 'notice', 'ready'].includes(m.type)) return
  console.log(String(Date.now() - t0).padStart(5) + 'ms  ' + m.type.padEnd(16) + detail)
}

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', sessionId: 'probe-' + Date.now(), mode, autoAdvance: false }))
})
ws.on('message', (data) => {
  let m
  try { m = JSON.parse(data.toString()) } catch { return }
  line(m)
  if (m.type === 'ready') setTimeout(() => ws.send(JSON.stringify({ type: 'user_text', text: texts[0] })), 150)
  if (m.type === 'done') {
    turn += 1
    if (turn < texts.length) {
      console.log('--- 下一轮 ---')
      setTimeout(() => ws.send(JSON.stringify({ type: 'user_text', text: texts[turn] })), 250)
    } else {
      setTimeout(() => { ws.close(); process.exit(0) }, 300)
    }
  }
})
ws.on('error', (err) => { console.error('WS error', err.message); process.exit(1) })
setTimeout(() => { console.error('timeout'); process.exit(2) }, 120000)

import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const list = await (await fetch('http://127.0.0.1:9224/json/list')).json()
const target = list.find(item => item.type === 'page' && String(item.url).includes('5288'))
if (!target) throw new Error('no page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
let nextId = 0
const pending = new Map()
const errors = []
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
ws.on('message', (data) => {
  const message = JSON.parse(data.toString())
  if (message.id && pending.has(message.id)) {
    const entry = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
    else entry.resolve(message.result)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text)
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(a => a.value || a.description || '').join(' '))
})
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
await call('Page.enable')
await call('Runtime.enable')
await call('Page.reload', { ignoreCache: true })
await sleep(1800)
await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await call('Runtime.evaluate', { expression: "document.getElementById('text-input').value='放首小星星的音乐'; document.getElementById('send-btn').click(); 'sent'", returnByValue: true })
await sleep(12000)
const info = await call('Runtime.evaluate', { expression: "(() => { const q=window.__qiqi; return JSON.stringify({pending:!!q.state.pendingMusic, ttsBusy:q.tts.busy, music:q.audio.musicEl?{paused:q.audio.musicEl.paused,src:q.audio.musicEl.src}:null, phase:q.state.phase, status:document.getElementById('status-text').textContent, sub:document.getElementById('caption-sub').textContent, ctx:q.audio.ctx?q.audio.ctx.state:null, next:q.audio.nextTime, now:q.audio.ctx?q.audio.ctx.currentTime:null, button:document.querySelector('.media-music button')?.textContent}) })()", returnByValue: true })
console.log('INFO', info.result.value)
const chat = await call('Runtime.evaluate', { expression: "document.getElementById('chat').innerText.slice(-600)", returnByValue: true })
console.log('CHAT', chat.result.value)
const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
writeFileSync('.tmp/qiqi-music-auto.png', Buffer.from(shot.data, 'base64'))
console.log('ERRORS', JSON.stringify(errors.slice(0, 10)))
ws.close()

import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

let list = await (await fetch('http://127.0.0.1:9224/json/list')).json()
let target = list.find(item => item.type === 'page' && String(item.url).includes('5288'))
if (!target) {
  target = await (await fetch('http://127.0.0.1:9224/json/new?http://127.0.0.1:5288', { method: 'PUT' })).json()
}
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
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(message.params.args.map(a => a.value || a.description || '').join(' '))
  }
})
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
await call('Page.enable')
await call('Runtime.enable')
await call('Page.reload', { ignoreCache: true })
await new Promise(r => setTimeout(r, 1800))
await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await call('Runtime.evaluate', { expression: "(() => { const b=document.querySelector('[data-age=\"6-8\"]'); if(b) b.click(); return 'age' })()", returnByValue: true })
await sleep(1000)
await call('Runtime.evaluate', { expression: "document.getElementById('mic-btn').click(); 'recording'", returnByValue: true })
await sleep(2800)
const mid = await call('Runtime.evaluate', { expression: "JSON.stringify({transcriptHidden:document.getElementById('transcript').hidden, transcript:document.getElementById('transcript-text').textContent, input:document.getElementById('text-input').value, status:document.getElementById('status-text').textContent})", returnByValue: true })
console.log('MID', mid.result.value)
await call('Runtime.evaluate', { expression: "document.getElementById('mic-btn').click(); 'stopped'", returnByValue: true })
await sleep(3000)
const end = await call('Runtime.evaluate', { expression: "JSON.stringify({transcriptHidden:document.getElementById('transcript').hidden, input:document.getElementById('text-input').value, hint:document.getElementById('hint').textContent, status:document.getElementById('status-text').textContent})", returnByValue: true })
console.log('END', end.result.value)
const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
writeFileSync('.tmp/qiqi-voice.png', Buffer.from(shot.data, 'base64'))
console.log('ERRORS', JSON.stringify(errors.slice(0, 10)))
ws.close()

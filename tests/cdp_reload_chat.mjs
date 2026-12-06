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
await sleep(300)
const age = await call('Runtime.evaluate', { expression: "(() => { const b=document.querySelector('[data-age=\"6-8\"]'); if(b) b.click(); return JSON.stringify({age:localStorage.getItem('qiqi.age'), onboarding: document.getElementById('onboarding').hidden}) })()", returnByValue: true })
console.log('AGE', age.result.value)
const send = await call('Runtime.evaluate', { expression: "(() => { const i=document.getElementById('text-input'); i.value='唱首小星星'; document.getElementById('send-btn').click(); return 'sent' })()", returnByValue: true })
console.log('SEND', send.result.value)
await sleep(9000)
const chat = await call('Runtime.evaluate', { expression: "document.getElementById('chat').innerText", returnByValue: true })
console.log('CHAT', chat.result.value.slice(-900))
const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
writeFileSync('.tmp/qiqi-final-ui.png', Buffer.from(shot.data, 'base64'))
console.log('ERRORS', JSON.stringify(errors.slice(0, 10)))
ws.close()

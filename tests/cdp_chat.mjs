import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const text = process.argv[2] || '唱首小星星'
const wait = Number(process.argv[3] || 9000)
const name = process.argv[4] || 'chat'
const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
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
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(message.params.args.map(a => a.value || a.description || '').join(' '))
  }
})
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
await call('Page.enable')
await call('Runtime.enable')
await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
const send = await call('Runtime.evaluate', { expression: "(() => { const i=document.getElementById('text-input'); i.value=" + JSON.stringify(text) + "; document.getElementById('send-btn').click(); return 'sent' })()", returnByValue: true })
console.log('SEND', send.result.value)
await new Promise(r => setTimeout(r, wait))
const chat = await call('Runtime.evaluate', { expression: "document.getElementById('chat').innerText", returnByValue: true })
console.log('CHAT', chat.result.value.slice(-1500))
const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
writeFileSync('.tmp/qiqi-' + name + '.png', Buffer.from(shot.data, 'base64'))
console.log('ERRORS', JSON.stringify(errors.slice(0, 10)))
ws.close()

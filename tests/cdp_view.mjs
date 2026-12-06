import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const width = Number(process.argv[2] || 1440)
const height = Number(process.argv[3] || 900)
const name = process.argv[4] || 'view'
const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const target = list.find(item => item.type === 'page' && String(item.url).includes('5288'))
if (!target) throw new Error('no page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
let nextId = 0
const pending = new Map()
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
  }
})
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
await call('Page.enable')
await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 })
await new Promise(r => setTimeout(r, 500))
const info = await call('Runtime.evaluate', { expression: "JSON.stringify({w:innerWidth,h:innerHeight,scrollY:document.querySelector('.chat').scrollTop})", returnByValue: true })
console.log('VIEW', info.result.value)
const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
writeFileSync('.tmp/qiqi-' + name + '.png', Buffer.from(shot.data, 'base64'))
console.log('saved', name)
ws.close()

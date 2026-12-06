import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const target = list.find(item => item.type === 'page' && String(item.url).includes('5288')) || list.find(item => item.type === 'page')
if (!target) throw new Error('no page target')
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
  if (message.method === 'Runtime.exceptionThrown') {
    const detail = message.params.exceptionDetails
    errors.push((detail.exception && detail.exception.description) || detail.text)
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(message.params.args.map(a => a.value || a.description || '').join(' '))
  }
  if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    errors.push(message.params.entry.text)
  }
})
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
await call('Page.enable')
await call('Runtime.enable')
await call('Log.enable')
await call('Runtime.evaluate', { expression: "(() => { const b=document.querySelector('[data-age=\"6-8\"]'); if(b) b.click(); return 'clicked' })()", returnByValue: true })
await sleep(1200)
const state = await call('Runtime.evaluate', { expression: "JSON.stringify({age:localStorage.getItem('qiqi.age'), onboardingHidden:document.getElementById('onboarding').hidden, transcriptHidden:document.getElementById('transcript').hidden})", returnByValue: true })
console.log('STATE', state.result.value)
await call('Runtime.evaluate', { expression: "document.getElementById('text-input').value='你好'; document.getElementById('send-btn').click(); 'sent'", returnByValue: true })
await sleep(6000)
const chat = await call('Runtime.evaluate', { expression: "document.getElementById('chat').innerText", returnByValue: true })
console.log('CHAT', chat.result.value.slice(0, 800))
const shot = await call('Page.captureScreenshot', { format: 'png' })
writeFileSync('.tmp/qiqi-main.png', Buffer.from(shot.data, 'base64'))
console.log('ERRORS', JSON.stringify(errors.slice(0, 10)))
ws.close()

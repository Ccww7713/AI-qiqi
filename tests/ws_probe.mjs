import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

const text = process.argv[2] || '你好'
const timeout = Number(process.argv[3] || 30000)
const ws = new WebSocket(process.env.QI_QI_WS || 'ws://127.0.0.1:5288/ws')
let done = false
const timer = setTimeout(() => { console.log('TIMEOUT'); process.exit(1) }, timeout)
const events = []
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', sessionId: 'probe-' + Date.now(), ageBand: '6-8' }))
})
ws.on('message', data => {
  const msg = JSON.parse(data.toString())
  events.push(msg)
  if (msg.type === 'ready') {
    console.log('READY', msg.sessionId, Object.keys(msg.capabilities || {}).join(','))
    ws.send(JSON.stringify({ type: 'user_text', text }))
  } else if (msg.type === 'react') {
    console.log('REACT', msg.phase, msg.tool || '', msg.text || msg.summary || '')
  } else if (msg.type === 'assistant_delta') {
    process.stdout.write(msg.text)
  } else if (msg.type === 'assistant_done') {
    console.log('\nDONE', JSON.stringify({ fastPath: msg.fastPath, text: msg.text }))
  } else if (msg.type === 'speak') {
    console.log('SPEAK', msg.text)
  } else if (msg.type === 'story_choice') {
    console.log('STORY_CHOICE', JSON.stringify({ question: msg.question, options: msg.options }))
  } else if (msg.type === 'media') {
    console.log('MEDIA', JSON.stringify(msg).slice(0, 500))
  } else if (msg.type === 'safety') {
    console.log('SAFETY', JSON.stringify(msg))
  } else if (msg.type === 'error') {
    console.log('ERROR', JSON.stringify(msg))
  } else if (msg.type === 'done') {
    done = true
    clearTimeout(timer)
    setTimeout(() => { ws.close(); process.exit(0) }, 200)
  }
})
ws.on('error', e => { console.log('WSERR', e.message); process.exit(1) })

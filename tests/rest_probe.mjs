import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const port = Number(process.argv[2] || 5291)
const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws')
let sent = 0
let restSeen = false
const timer = setTimeout(() => { console.log('TIMEOUT'); process.exit(1) }, 30000)
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', sessionId: 'rest-' + Date.now(), ageBand: '6-8' })))
ws.on('message', data => {
  const msg = JSON.parse(data.toString())
  if (msg.type === 'ready') {
    ws.send(JSON.stringify({ type: 'user_text', text: '你好' }))
    sent = 1
  } else if (msg.type === 'rest') {
    restSeen = true
    console.log('REST', JSON.stringify(msg))
  } else if (msg.type === 'assistant_done' && sent === 2) {
    console.log('AFTER_REST_TEXT', JSON.stringify(msg.text))
  } else if (msg.type === 'done') {
    if (sent === 1) {
      setTimeout(() => { sent = 2; ws.send(JSON.stringify({ type: 'user_text', text: '你好' })) }, 6200)
    } else if (sent === 2) {
      setTimeout(() => { sent = 3; ws.send(JSON.stringify({ type: 'user_text', text: '你好' })) }, 4500)
    } else if (sent === 3) {
      clearTimeout(timer)
      console.log('REST_SEEN', restSeen)
      process.exit(restSeen ? 0 : 1)
    }
  }
})

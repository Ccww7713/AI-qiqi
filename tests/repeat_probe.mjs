import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const ws = new WebSocket('ws://127.0.0.1:5288/ws')
let finals = []
let done = 0
const timer = setTimeout(() => { console.log('TIMEOUT'); process.exit(1) }, 60000)
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', sessionId: 'repeat-' + Date.now(), ageBand: '6-8' })))
ws.on('message', data => {
  const msg = JSON.parse(data.toString())
  if (msg.type === 'ready') {
    ws.send(JSON.stringify({ type: 'user_text', text: '讲一个很短的小恐龙故事' }))
  } else if (msg.type === 'assistant_done') {
    finals.push(msg.text)
    if (finals.length === 1) {
      setTimeout(() => ws.send(JSON.stringify({ type: 'user_text', text: '再讲一遍' })), 500)
    }
  } else if (msg.type === 'done') {
    done++
    if (done >= 2) {
      clearTimeout(timer)
      console.log('FINALS', JSON.stringify(finals, null, 2))
      console.log('REPLAY_OK', finals[1] && finals[0] && finals[1].replace('（快速响应）', '') === finals[0].replace('（快速响应）', ''))
      process.exit(0)
    }
  }
})

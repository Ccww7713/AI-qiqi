import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const text = process.argv[2] || '我想看动画，一只小恐龙在草地上跳舞'
const ws = new WebSocket('ws://127.0.0.1:5288/ws')
let pending = ''
const timer = setTimeout(() => { console.log('TIMEOUT', pending); process.exit(1) }, 240000)
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', sessionId: 'video-' + Date.now(), ageBand: '6-8' })))
ws.on('message', data => {
  const msg = JSON.parse(data.toString())
  if (msg.type === 'ready') { console.log('READY'); ws.send(JSON.stringify({ type: 'user_text', text })) }
  else if (msg.type === 'react') console.log('REACT', msg.phase, msg.tool || '', msg.summary || msg.text || '')
  else if (msg.type === 'assistant_done') { console.log('FINAL', JSON.stringify(msg.text)); pending = msg.text }
  else if (msg.type === 'video_pending') console.log('VIDEO_PENDING', JSON.stringify(msg))
  else if (msg.type === 'video_ready') { console.log('VIDEO_READY', JSON.stringify(msg)); clearTimeout(timer); setTimeout(() => process.exit(0), 500) }
  else if (msg.type === 'video_failed') { console.log('VIDEO_FAILED', JSON.stringify(msg)); clearTimeout(timer); setTimeout(() => process.exit(0), 500) }
  else if (msg.type === 'error') console.log('ERROR', JSON.stringify(msg))
})
ws.on('error', e => { console.log('WSERR', e.message); process.exit(1) })

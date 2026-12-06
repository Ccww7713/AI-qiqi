import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

const text = process.argv[2] || '奇奇你好，今天天气真好，我们一起听故事吧。'

function resample16k(pcm, rate) {
  const n = Math.floor(pcm.length / 2)
  const outN = Math.floor(n * 16000 / rate)
  const out = Buffer.alloc(outN * 2)
  for (let i = 0; i < outN; i++) {
    const pos = i * rate / 16000
    const i0 = Math.floor(pos), i1 = Math.min(i0 + 1, n - 1), f = pos - i0
    const s0 = pcm.readInt16LE(i0 * 2), s1 = pcm.readInt16LE(i1 * 2)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s0 * (1 - f) + s1 * f))), i * 2)
  }
  return out
}

const t0 = Date.now()
const res = await fetch('http://127.0.0.1:5288/api/tts', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text, voice: 'zh_female_xiaohe_uranus_bigtts', rate: 0 }),
})
const provider = res.headers.get('x-tts-provider')
const type = res.headers.get('content-type')
const pcm24 = Buffer.from(await res.arrayBuffer())
console.log('TTS', res.status, provider, type, 'bytes', pcm24.length, 'ms', Date.now() - t0)
if (!res.ok) process.exit(1)
const pcm16 = resample16k(pcm24, 24000)

const ws = new WebSocket('ws://127.0.0.1:5288/ws/asr')
let partials = []
let finished = false
const timer = setTimeout(() => { console.log('ASR TIMEOUT', JSON.stringify(partials.slice(-3))); process.exit(1) }, 40000)
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'start' }))
  setTimeout(() => {
    const chunk = 3200
    let off = 0
    const tick = () => {
      if (finished) return
      const end = Math.min(off + chunk, pcm16.length)
      ws.send(pcm16.subarray(off, end))
      if (end < pcm16.length) { off = end; setTimeout(tick, 90) } else { setTimeout(() => ws.send(JSON.stringify({ type: 'stop' })), 200) }
    }
    tick()
  }, 200)
})
ws.on('message', data => {
  const msg = JSON.parse(data.toString())
  if (msg.type === 'partial') { if (partials[partials.length - 1] !== msg.text) partials.push(msg.text) }
  if (msg.type === 'ready') console.log('ASR ready')
  if (msg.type === 'final') {
    finished = true
    clearTimeout(timer)
    console.log('ASR final', JSON.stringify(msg.text))
    console.log('ASR partials', JSON.stringify(partials.slice(-6)))
    ws.close()
    process.exit(0)
  }
  if (msg.type === 'error') { console.log('ASR error', msg.message); process.exit(1) }
})
ws.on('error', e => { console.log('ASR WSERR', e.message); process.exit(1) })

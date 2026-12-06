import { writeFileSync } from 'node:fs'

const res = await fetch('http://127.0.0.1:5288/api/tts', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: '奇奇你好，今天天气真好，我们一起听故事吧。', rate: 0 }),
})
if (!res.ok) throw new Error('tts ' + res.status)
const pcm24 = Buffer.from(await res.arrayBuffer())
const inputRate = 24000
const samples = Math.floor(pcm24.length / 2)
const outN = Math.floor(samples * 16000 / inputRate)
const pcm16 = Buffer.alloc(outN * 2)
for (let i = 0; i < outN; i++) {
  const pos = i * inputRate / 16000
  const i0 = Math.floor(pos)
  const i1 = Math.min(i0 + 1, samples - 1)
  const f = pos - i0
  const s0 = pcm24.readInt16LE(i0 * 2)
  const s1 = pcm24.readInt16LE(i1 * 2)
  pcm16.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s0 * (1 - f) + s1 * f))), i * 2)
}
const header = Buffer.alloc(44)
header.write('RIFF', 0)
header.writeUInt32LE(36 + pcm16.length, 4)
header.write('WAVE', 8)
header.write('fmt ', 12)
header.writeUInt32LE(16, 16)
header.writeUInt16LE(1, 20)
header.writeUInt16LE(1, 22)
header.writeUInt32LE(16000, 24)
header.writeUInt32LE(32000, 28)
header.writeUInt16LE(2, 32)
header.writeUInt16LE(16, 34)
header.write('data', 36)
header.writeUInt32LE(pcm16.length, 40)
writeFileSync('.tmp/fake-voice.wav', Buffer.concat([header, pcm16]))
console.log('wrote .tmp/fake-voice.wav', 44 + pcm16.length, 'bytes', (pcm16.length / 32000).toFixed(1) + 's')

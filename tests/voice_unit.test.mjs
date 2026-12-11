import test from 'node:test'
import assert from 'node:assert/strict'
import { VadGate, matchWake, matchStop, normalizeAsr } from '../public/voice.js'

test('wake normalization and matching', () => {
  assert.equal(normalizeAsr('你好，七七，讲个故事。'), '你好，奇奇，讲个故事。')
  assert.deepEqual(matchWake('你好，奇奇'), { phrase: '你好奇奇', before: '', after: '' })
  assert.equal(matchWake('你好，奇奇，讲一个恐龙的故事。').after, '讲一个恐龙的故事')
  assert.equal(matchWake('你好奇奇讲一个恐龙的故事。').after, '讲一个恐龙的故事')
  assert.equal(matchWake('嗨，琪琪').after, '')
  assert.equal(matchWake('奇奇你好').after, '')
  assert.equal(matchWake('你好呀奇奇，唱首歌').after, '唱首歌')
  assert.equal(matchWake('奇奇'), null)
})

test('播放中直接叫停：只认窄词表', () => {
  assert.equal(matchStop('停一下'), true)
  assert.equal(matchStop('停下来吧'), true)
  assert.equal(matchStop('我不想听故事了'), true)
  assert.equal(matchStop('别讲了'), true)
  assert.equal(matchStop('奇奇停一下'), true)
  assert.equal(matchStop('今天天气真好'), false)
  assert.equal(matchStop('讲个故事'), false)
  assert.equal(matchStop(''), false)
})

function calibration(vad, rms = 0.002) {
  for (let i = 0; i < 20; i++) vad.push(rms, 40)
}

test('VAD detects onset and 2 second silence', () => {
  const vad = new VadGate({ silenceMs: 2000, wakeSilenceMs: 1500, maxSpeechMs: 15000 })
  calibration(vad)
  let onset = null
  for (let i = 0; i < 8 && !onset; i++) {
    const event = vad.push(0.05, 40)
    if (event?.type === 'onset') onset = event
  }
  assert.ok(onset)
  let ended = null
  for (let i = 0; i < 37; i++) {
    const event = vad.push(0.002, 40)
    if (event) ended = event
  }
  assert.equal(ended, null)
  for (let i = 0; i < 20; i++) {
    const event = vad.push(0.002, 40)
    if (event) ended = event
  }
  assert.equal(ended?.type, 'end')
  assert.equal(ended?.reason, 'silence')
})

test('3–5 岁节奏：静音 3.2 秒才算说完', () => {
  const vad = new VadGate({ silenceMs: 3200, maxSpeechMs: 20000 })
  calibration(vad)
  let onset = null
  for (let i = 0; i < 8 && !onset; i++) {
    const event = vad.push(0.05, 40)
    if (event?.type === 'onset') onset = event
  }
  assert.ok(onset)
  for (let i = 0; i < 10; i++) vad.push(0.05, 40)
  let ended = null
  // 2 秒静音：孩子可能只是在想，不能断
  for (let i = 0; i < 50; i++) {
    const event = vad.push(0.002, 40)
    if (event?.type === 'end') ended = event
  }
  assert.equal(ended, null)
  // 累计 3.6 秒：这时才算说完
  for (let i = 0; i < 40; i++) {
    const event = vad.push(0.002, 40)
    if (event?.type === 'end') ended = event
  }
  assert.equal(ended?.type, 'end')
})

test('慢孩子一句话最长 20 秒', () => {
  const vad = new VadGate({ silenceMs: 3200, maxSpeechMs: 20000 })
  calibration(vad)
  let onset = null
  let ended = null
  for (let i = 0; i < 400; i++) {
    const event = vad.push(0.05, 40)
    if (event?.type === 'onset') onset = event
    if (event?.type === 'end') ended = event
  }
  assert.ok(onset)
  assert.equal(ended, null)
  for (let i = 0; i < 120; i++) {
    const event = vad.push(0.05, 40)
    if (event?.type === 'end') ended = event
  }
  assert.equal(ended?.reason, 'max')
})

test('VAD caps a too-long utterance', () => {
  const vad = new VadGate({ silenceMs: 2000, maxSpeechMs: 600 })
  calibration(vad)
  let onset = null
  let ended = null
  for (let i = 0; i < 40; i++) {
    const event = vad.push(0.05, 40)
    if (event?.type === 'onset') onset = event
    if (event?.type === 'end') ended = event
  }
  assert.ok(onset)
  assert.equal(ended?.reason, 'max')
})

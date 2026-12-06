import { createRequire } from 'node:module'
import { gzipSync, gunzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { config } from './config.js'
import { getKeys } from './credentials.js'
import { log, logError } from './log.js'

const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

function msHeader(type, flags, serialization, compression) {
  return Buffer.from([0x11, (type << 4) | flags, (serialization << 4) | compression, 0])
}

function asrFrame(type, flags, seq, payload) {
  const parts = [msHeader(type, flags, 1, 1)]
  if (flags & 0x01) {
    const sequence = Buffer.alloc(4)
    sequence.writeInt32BE(seq)
    parts.push(sequence)
  }
  const body = gzipSync(payload)
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.byteLength)
  parts.push(size, body)
  return Buffer.concat(parts)
}

function parseAsr(data) {
  const buffer = Buffer.from(data)
  const headerSize = (buffer[0] & 0x0f) * 4
  const type = buffer[1] >> 4
  const flags = buffer[1] & 0x0f
  const compression = buffer[2] & 0x0f
  let offset = headerSize
  let seq = 0
  if (flags & 0x01) { seq = buffer.readInt32BE(offset); offset += 4 }
  const last = (flags & 0x02) !== 0
  if (type === 15) {
    const code = buffer.readUInt32BE(offset); offset += 4
    const size = buffer.readUInt32BE(offset); offset += 4
    return { type, last, seq, code, payload: buffer.subarray(offset, offset + size).toString('utf8') }
  }
  const size = buffer.readUInt32BE(offset); offset += 4
  let payload = buffer.subarray(offset, offset + size)
  if (compression === 1) payload = gunzipSync(payload)
  let json = null
  try { json = JSON.parse(payload.toString('utf8') || '{}') } catch {}
  return { type, last, seq, payload: json }
}

export function asrStatus() {
  return {
    primary: 'doubao',
    fallback: ['browser'],
    doubaoAvailable: Boolean(getKeys().volcSpeech),
    sampleRate: 16000,
  }
}

export function attachAsr(client) {
  const key = getKeys().volcSpeech
  const send = (obj) => { try { if (client.readyState === 1) client.send(JSON.stringify(obj)) } catch {} }
  if (!key || config.asrProvider === 'browser') {
    send({ type: 'error', provider: 'doubao', message: '豆包语音识别未配置' })
    try { client.close() } catch {}
    return
  }

  let upstream = null
  let started = false
  let stopped = false
  let closed = false
  let seq = 2
  let pending = null
  let lastText = ''
  let buffered = []
  let timer = null

  const closeAll = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    try { upstream?.close() } catch {}
    try { client.close() } catch {}
  }

  const fail = (message) => {
    log('asr_error', { message: String(message).slice(0, 300) })
    send({ type: 'error', provider: 'doubao', message: String(message).slice(0, 300) })
    closeAll()
  }

  const sendFrame = (chunk, last = false) => {
    if (!upstream || upstream.readyState !== 1) return
    const frame = asrFrame(2, last ? 3 : 1, last ? -seq : seq, chunk)
    try { upstream.send(frame) } catch (error) { fail(error.message); return }
    if (!last) seq += 1
  }

  const flush = () => {
    if (!upstream || upstream.readyState !== 1) return
    for (const chunk of buffered) sendFrame(chunk, false)
    buffered = []
  }

  const start = () => {
    if (started) return
    started = true
    upstream = new WebSocket(config.asr.url, {
      headers: {
        'X-Api-Key': key,
        'X-Api-Resource-Id': config.asr.resourceId,
        'X-Api-Request-Id': randomUUID(),
        'X-Api-Connect-Id': randomUUID(),
        'X-Api-Sequence': '-1',
      },
      perMessageDeflate: false,
      maxPayload: 8 * 1024 * 1024,
    })
    timer = setTimeout(() => fail('语音识别超时'), 30000)
    upstream.on('unexpected-response', (_req, res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => fail('豆包 ASR HTTP ' + res.statusCode + ' ' + body.slice(0, 160)))
    })
    upstream.on('error', (error) => fail('豆包 ASR 连接失败：' + error.message))
    upstream.on('open', () => {
      const init = {
        user: { uid: 'qiqi' },
        audio: { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 },
        request: {
          model_name: 'bigmodel',
          enable_itn: true,
          enable_punc: true,
          enable_ddc: true,
          show_utterances: true,
          enable_nonstream: false,
        },
      }
      try { upstream.send(asrFrame(1, 1, 1, Buffer.from(JSON.stringify(init)))) } catch (error) { fail(error.message); return }
      send({ type: 'ready', provider: 'doubao' })
      flush()
    })
    upstream.on('message', (data) => {
      let message
      try { message = parseAsr(data) } catch (error) { fail('豆包 ASR 数据解析失败'); return }
      if (message.type === 15) { fail('豆包 ASR 错误：' + (message.payload || message.code)); return }
      const text = message.payload?.result?.text
      if (typeof text === 'string' && text && text !== lastText) {
        lastText = text
        send({ type: 'partial', provider: 'doubao', text })
      }
      if (message.last) {
        clearTimeout(timer)
        send({ type: 'final', provider: 'doubao', text: lastText })
        log('asr_final', { chars: lastText.length })
        closeAll()
      }
    })
  }

  const handleAudio = (chunk) => {
    // 结束包（负 seq）发出去以后，豆包会拒绝后续音频并回
    // "last packet has been received already"。浏览器那边 VAD 收尾到 final
    // 之间还有几百毫秒的帧，必须在这里挡掉，否则孩子屏幕上会弹出技术报错。
    if (closed || stopped) return
    if (!started) start()
    if (!upstream || upstream.readyState !== 1) { buffered.push(chunk); return }
    if (pending) sendFrame(pending, false)
    pending = chunk
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    // 一句话都没收到就停：不必开上游会话，直接给个空 final。
    if (!started) {
      send({ type: 'final', provider: 'doubao', text: lastText })
      closeAll()
      return
    }
    const finish = () => {
      try {
        if (upstream?.readyState === 1) {
          const lastChunk = pending || Buffer.alloc(0)
          sendFrame(lastChunk, true)
        } else {
          send({ type: 'final', provider: 'doubao', text: lastText })
          closeAll()
        }
      } catch (error) { fail(error.message) }
    }
    if (upstream?.readyState === 1) finish()
    else setTimeout(finish, 800)
    setTimeout(() => {
      if (!closed) {
        send({ type: 'final', provider: 'doubao', text: lastText })
        closeAll()
      }
    }, 4000)
  }

  client.on('message', (data, isBinary) => {
    if (isBinary) { handleAudio(Buffer.from(data)); return }
    let message
    try { message = JSON.parse(data.toString('utf8')) } catch { return }
    // 'start' 不再立刻连豆包：等第一帧音频到了再开。
    // 否则"VAD 抖动开了流又没声音"会留下空会话，豆包十秒后回
    // "Timed out waiting for the next audio packet"，白报一次错。
    if (message.type === 'stop') stop()
    else if (message.type === 'cancel') closeAll()
  })
  client.on('close', closeAll)
  client.on('error', closeAll)
}

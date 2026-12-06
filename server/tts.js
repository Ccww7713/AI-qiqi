import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { config } from './config.js'
import { getKeys } from './credentials.js'
import { log, logError } from './log.js'

const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')
const CRLF = String.fromCharCode(13) + String.fromCharCode(10)

function msHeader(type, flags, serialization, compression) {
  return Buffer.from([0x11, (type << 4) | flags, (serialization << 4) | compression, 0])
}

function ttsFrame(event, session, payload) {
  const body = Buffer.from(JSON.stringify(payload || {}))
  const parts = [msHeader(1, 4, 1, 0)]
  const eventBytes = Buffer.alloc(4)
  eventBytes.writeInt32BE(event)
  parts.push(eventBytes)
  if (![1, 2, 50, 51, 52, 53].includes(event)) {
    const sessionBytes = Buffer.from(session || '')
    const size = Buffer.alloc(4)
    size.writeUInt32BE(sessionBytes.byteLength)
    parts.push(size, sessionBytes)
  }
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.byteLength)
  parts.push(size, body)
  return Buffer.concat(parts)
}

function parseTts(data) {
  const buffer = Buffer.from(data)
  const headerSize = (buffer[0] & 0x0f) * 4
  const type = buffer[1] >> 4
  const flags = buffer[1] & 0x0f
  let offset = headerSize
  let event = 0
  let session = ''
  if (flags & 0x04) {
    event = buffer.readInt32BE(offset)
    offset += 4
    const size = buffer.readUInt32BE(offset)
    offset += 4
    session = buffer.subarray(offset, offset + size).toString('utf8')
    offset += size
  }
  if (type === 15) {
    const code = buffer.readUInt32BE(offset)
    offset += 4
    const size = buffer.readUInt32BE(offset)
    offset += 4
    return { type, event, code, payload: buffer.subarray(offset, offset + size).toString('utf8') }
  }
  const size = buffer.readUInt32BE(offset)
  offset += 4
  const payload = buffer.subarray(offset, offset + size)
  if (type === 11) return { type, event, audio: payload, session }
  let json = null
  try { json = JSON.parse(payload.toString('utf8') || '{}') } catch {}
  return { type, event, session, payload: json }
}

class WavStripper {
  constructor() { this.header = Buffer.alloc(0); this.ready = false; this.odd = null }
  feed(chunk) {
    if (!chunk || !chunk.length) return Buffer.alloc(0)
    if (!this.ready) {
      this.header = Buffer.concat([this.header, chunk])
      const index = this.header.indexOf(Buffer.from('data'))
      if (index < 0) {
        if (this.header.length > 4096) throw new Error('TTS 返回的 WAV 头无效')
        return Buffer.alloc(0)
      }
      const start = index + 8
      this.ready = true
      const rest = this.header.subarray(start)
      this.header = Buffer.alloc(0)
      return this.#align(rest)
    }
    return this.#align(chunk)
  }
  #align(buffer) {
    if (this.odd) {
      buffer = Buffer.concat([this.odd, buffer])
      this.odd = null
    }
    if (buffer.length % 2 === 1) {
      this.odd = buffer.subarray(buffer.length - 1)
      buffer = buffer.subarray(0, buffer.length - 1)
    }
    return buffer
  }
}

function doubaoPcm(text, { voice, rate, signal } = {}) {
  return new Promise((resolve, reject) => {
    const key = getKeys().volcSpeech
    if (!key) return reject(new Error('缺少豆包语音 Key（AIHUB_VOLC_SPEECH_API_KEY）'))
    const chunks = []
    let waiter = null
    let ended = false
    let failure = null
    const ws = new WebSocket(config.tts.url, {
      headers: {
        'X-Api-Key': key,
        'X-Api-Resource-Id': config.tts.resourceId,
        'X-Api-Connect-Id': randomUUID(),
        'X-Control-Require-Usage-Tokens-Return': '*',
      },
      perMessageDeflate: false,
      maxPayload: 16 * 1024 * 1024,
    })
    const session = randomUUID()
    const stripper = new WavStripper()
    let settled = false
    let firstAudioAt = 0
    const started = Date.now()
    const stop = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try { ws.close() } catch {}
      if (error) { failure = error; if (waiter) { const w = waiter; waiter = null; w() } reject(error) }
    }
    const timer = setTimeout(() => stop(new Error('豆包 TTS 超时')), 12000)
    const onAbort = () => stop(new Error('已取消'))
    if (signal?.aborted) return stop(new Error('已取消'))
    signal?.addEventListener('abort', onAbort, { once: true })
    const wake = () => { if (waiter) { const w = waiter; waiter = null; w() } }
    ws.on('unexpected-response', (_req, res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => stop(new Error('豆包 TTS HTTP ' + res.statusCode + ' ' + body.slice(0, 200))))
    })
    ws.on('error', (error) => stop(new Error('豆包 TTS 连接失败：' + error.message)))
    ws.on('open', () => { ws.send(ttsFrame(1, null, {})) })
    ws.on('message', (data) => {
      if (settled) return
      let message
      try { message = parseTts(data) } catch (error) { stop(new Error('豆包 TTS 数据解析失败')); return }
      if (message.type === 15) { stop(new Error('豆包 TTS 错误：' + (message.payload || message.code))); return }
      if (message.type === 11) {
        if (!message.audio?.byteLength) return
        try {
          const pcm = stripper.feed(message.audio)
          if (pcm.length) {
            if (!firstAudioAt) firstAudioAt = Date.now() - started
            chunks.push(pcm)
            wake()
          }
        } catch (error) { stop(error) }
        return
      }
      if (message.event === 50) {
        const audioParams = { format: 'wav', sample_rate: config.tts.sampleRate }
        if (Number(rate)) audioParams.speech_rate = Number(rate)
        ws.send(ttsFrame(100, session, {
          req_params: { speaker: voice || config.tts.voice, audio_params: audioParams },
        }))
        return
      }
      if (message.event === 150) {
        const audioParams = { format: 'wav', sample_rate: config.tts.sampleRate }
        if (Number(rate)) audioParams.speech_rate = Number(rate)
        ws.send(ttsFrame(200, session, {
          req_params: { speaker: voice || config.tts.voice, audio_params: audioParams, text },
        }))
        setTimeout(() => { try { ws.send(ttsFrame(102, session, {})) } catch {} }, 300)
        return
      }
      if (message.event === 152) {
        clearTimeout(timer)
        settled = true
        signal?.removeEventListener('abort', onAbort)
        try { ws.close() } catch {}
        ended = true
        wake()
        resolve({ chunks, firstAudioAt, totalMs: Date.now() - started })
        return
      }
      if (message.event === 153) { stop(new Error('豆包 TTS 合成失败：' + JSON.stringify(message.payload).slice(0, 200))); return }
    })
  })
}

function asyncFromChunks(chunks) {
  return (async function* () { for (const chunk of chunks) yield chunk })()
}

function secMsGec() {
  let ticks = Math.floor(Date.now() / 1000) + 11644473600
  ticks -= ticks % 300
  ticks *= 10000000
  return createHash('sha256').update(String(ticks) + config.edgeTts.token, 'ascii').digest('hex').toUpperCase()
}

function edgeTts(text, { voice, rate, signal } = {}) {
  return new Promise((resolve, reject) => {
    const token = config.edgeTts.token
    const url = config.edgeTts.url + '?Ocp-Apim-Subscription-Key=' + token
      + '&ConnectionId=' + randomUUID()
      + '&Sec-MS-GEC=' + secMsGec()
      + '&Sec-MS-GEC-Version=1-' + config.edgeTts.version
    const ws = new WebSocket(url, {
      headers: {
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + config.edgeTts.version + ' Safari/537.36 Edg/' + config.edgeTts.version,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      perMessageDeflate: false,
    })
    const buffers = []
    let settled = false
    const timer = setTimeout(() => finish(new Error('Edge TTS 超时')), 15000)
    const onAbort = () => finish(new Error('已取消'))
    signal?.addEventListener('abort', onAbort, { once: true })
    function finish(error, data) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try { ws.close() } catch {}
      if (error) reject(error)
      else resolve(Buffer.concat(buffers))
    }
    ws.on('unexpected-response', (_req, res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => finish(new Error('Edge TTS HTTP ' + res.statusCode + ' ' + body.slice(0, 100))))
    })
    ws.on('error', (error) => finish(new Error('Edge TTS 连接失败：' + error.message)))
    ws.on('open', () => {
      if (process.env.QI_QI_DEBUG === '1') console.log('EDGE OPEN')
      const ts = new Date().toISOString()
      const rateText = Number(rate) ? (rate > 0 ? '+' : '') + rate + '%' : '+0%'
      const configBody = {
        context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } },
      }
      ws.send([
        'X-Timestamp:' + ts,
        'Content-Type:application/json; charset=utf-8',
        'Path:speech.config',
        '',
        JSON.stringify(configBody),
      ].join(CRLF))
      const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='" + (voice || config.edgeTts.voice) + "'><prosody rate='" + rateText + "' pitch='+0Hz'>" + escapeXml(text) + '</prosody></voice></speak>'
      ws.send([
        'X-RequestId:' + randomUUID().replace(/-/g, ''),
        'Content-Type:application/ssml+xml',
        'X-Timestamp:' + ts,
        'Path:ssml',
        '',
        ssml,
      ].join(CRLF))
    })
    ws.on('message', (data, isBinary) => {
      if (settled) return
      if (!isBinary && process.env.QI_QI_DEBUG === '1') console.log('EDGE TEXT', data.toString('utf8').slice(0, 260))
      if (!isBinary && data.toString('utf8').includes('Path:turn.end')) console.log('EDGE END')
      if (isBinary) {
        const buffer = Buffer.from(data)
        const headerLen = buffer.readUInt16BE(0)
        const head = buffer.subarray(2, 2 + headerLen).toString('utf8')
        if (head.includes('Path:audio')) buffers.push(buffer.subarray(2 + headerLen))
        return
      }
      if (data.toString('utf8').includes('Path:turn.end')) finish(null, Buffer.concat(buffers))
    })
  })
}

function escapeXml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

const cache = new Map()
let doubaoDisabledUntil = 0

function cacheKey(text, voice, rate) {
  return (voice || config.tts.voice) + '|' + (rate || 0) + '|' + text
}

export function ttsStatus() {
  return {
    primary: 'doubao',
    fallback: ['edge', 'browser'],
    doubaoAvailable: Boolean(getKeys().volcSpeech) && Date.now() >= doubaoDisabledUntil,
    edgeAvailable: true,
  }
}

export async function synthesize(text, options = {}) {
  const value = String(text || '').trim()
  if (!value) throw new Error('TTS 文本为空')
  if (value.length > 300) throw new Error('TTS 文本过长')
  const voice = options.voice || config.tts.voice
  const rate = Number(options.rate) || 0
  const key = cacheKey(value, voice, rate)
  const hit = cache.get(key)
  if (hit) return { provider: 'doubao', contentType: 'audio/L16;rate=24000;channels=1', sampleRate: 24000, cached: true, chunks: [hit] }

  const provider = config.ttsProvider
  if (provider !== 'browser' && provider !== 'edge' && Date.now() >= doubaoDisabledUntil) {
    try {
      const started = Date.now()
      const result = await doubaoPcm(value, { voice, rate, signal: options.signal })
      if (!result.chunks.length) throw new Error('豆包 TTS 没有返回音频')
      if (value.length <= 200) {
        if (cache.size >= 100) cache.delete(cache.keys().next().value)
        cache.set(key, Buffer.concat(result.chunks))
      }
      log('tts_doubao', { ms: Date.now() - started, firstAudioMs: result.firstAudioAt, chars: value.length })
      return {
        provider: 'doubao',
        contentType: 'audio/L16;rate=24000;channels=1',
        sampleRate: 24000,
        cached: false,
        chunks: result.chunks,
      }
    } catch (error) {
      doubaoDisabledUntil = Date.now() + 60 * 1000
      logError('tts_doubao_failed', error)
    }
  }

  if (provider !== 'browser') {
    try {
      const started = Date.now()
      const mp3 = await edgeTts(value, { voice: config.edgeTts.voice, rate, signal: options.signal })
      if (!mp3.length) throw new Error('Edge TTS 没有返回音频')
      log('tts_edge', { ms: Date.now() - started, chars: value.length })
      return { provider: 'edge', contentType: 'audio/mpeg', sampleRate: 24000, cached: false, buffer: mp3 }
    } catch (error) {
      logError('tts_edge_failed', error)
    }
  }
  const error = new Error('语音合成不可用')
  error.code = 'tts_unavailable'
  throw error
}

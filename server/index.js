import http from 'node:http'
import { createReadStream, existsSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { config, PUBLIC_DIR, ASSETS_DIR, publicConfig } from './config.js'
import { getKeys, keyStatus } from './credentials.js'
import { log, logError } from './log.js'
import { SessionManager, resetSession } from './sessions.js'
import { runTurn } from './agent.js'
import { synthesize, ttsStatus } from './tts.js'
import { attachAsr, asrStatus } from './asr.js'
import { ensureDirs, resolveMedia, cleanupMedia } from './media.js'
import { metingAvailable } from './meting.js'
import { handleMusicStream } from './music-stream.js'
import { memoryStore } from './memory-store.js'
import { createTrip, ensureProgram, elapsedMin, coverUntil, nextIdleOffer, tripView, IDLE_OFFER_TEXT, imagesLeft } from './trip.js'

const require = createRequire(import.meta.url)
const { WebSocketServer } = require('./../vendor/ws')

const sessions = new SessionManager()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

function setSecurity(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; font-src 'self';")
}

function json(res, status, value) {
  setSecurity(res)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

function readBody(req, limit = 200_000) {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    const parts = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return }
      parts.push(chunk)
    })
    req.on('end', () => resolvePromise(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

function serveFile(req, res, file) {
  if (!existsSync(file)) return false
  setSecurity(res)
  const ext = extname(file).toLowerCase()
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')
  const noCache = ['.html', '.css', '.js', '.json'].includes(ext)
  res.setHeader('Cache-Control', noCache ? 'no-store' : 'public, max-age=3600')
  createReadStream(file).pipe(res)
  return true
}

function capabilities() {
  const keys = keyStatus()
  const t = ttsStatus()
  const a = asrStatus()
  return {
    text: { primary: config.textModel, available: keys.arkPlan, fallback: ['retry', 'secondary', 'canned'] },
    image: { primary: config.imageModel, available: keys.arkPlan, fallback: ['local-sticker'] },
    video: { primary: config.videoModel, available: keys.minimax, fallback: ['local-animation'] },
    search: { primary: 'deepseek-search', available: keys.deepseek, fallback: ['wttr', 'knowledge'] },
    music: { primary: 'meting-agent', available: metingAvailable(), fallback: ['local-library', 'tts-lyrics', 'webaudio'] },
    tts: { primary: 'doubao', available: t.primary === 'doubao' && t.doubaoAvailable, fallback: ['edge', 'browser'], voice: config.tts.voice },
    asr: { primary: 'doubao', available: a.doubaoAvailable, fallback: ['browser'], sampleRate: 16000 },
  }
}

async function handleMemory(req, res, url) {
  try {
    if (req.method === 'GET') {
      const data = memoryStore.list()
      return json(res, 200, { facts: data.facts, moments: data.moments, count: data.facts.length + data.moments.length })
    }
    if (req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 8_000)).toString('utf8') || '{}')
      if (body.kind === 'moment') {
        const ok = memoryStore.saveMoment(body.content)
        return json(res, ok ? 200 : 400, { ok })
      }
      const ok = memoryStore.saveFact({ factKey: body.factKey, content: body.content, importance: body.importance })
      return json(res, ok ? 200 : 400, { ok })
    }
    if (req.method === 'DELETE') {
      if (url.searchParams.get('all') === '1') {
        memoryStore.clear()
        return json(res, 200, { ok: true })
      }
      return json(res, 200, { ok: memoryStore.forget(url.searchParams.get('factKey')) })
    }
    return json(res, 405, { error: 'method_not_allowed' })
  } catch (error) {
    logError('memory_route_failed', error)
    return json(res, 500, { error: 'memory_failed' })
  }
}

async function handleTts(req, res) {
  try {
    const body = JSON.parse((await readBody(req, 20_000)).toString('utf8') || '{}')
    const text = String(body.text || '').trim()
    if (!text) return json(res, 400, { error: 'text_empty' })
    if (text.length > 300) return json(res, 400, { error: 'text_too_long' })
    const result = await synthesize(text, { voice: body.voice, rate: body.rate })
    setSecurity(res)
    res.setHeader('X-TTS-Provider', result.provider)
    res.setHeader('Cache-Control', 'no-store')
    if (result.buffer) {
      res.writeHead(200, { 'Content-Type': result.contentType, 'Content-Length': result.buffer.length })
      return res.end(result.buffer)
    }
    const buffer = Buffer.concat(result.chunks || [])
    res.setHeader('Content-Type', result.contentType)
    res.setHeader('X-Sample-Rate', String(result.sampleRate || 24000))
    res.setHeader('Content-Length', String(buffer.length))
    res.writeHead(200)
    res.end(buffer)
  } catch (error) {
    logError('tts_route_failed', error)
    json(res, 502, { error: error.code || 'tts_unavailable', message: error.message })
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://' + (req.headers.host || '127.0.0.1'))
  try {
    if (url.pathname === '/api/health') {
      return json(res, 200, { ok: true, ...publicConfig(), model: config.textModel, capabilities: capabilities() })
    }
    if (url.pathname === '/api/tts' && req.method === 'POST') return handleTts(req, res)
    if (url.pathname === '/api/memory') return handleMemory(req, res, url)
    if (url.pathname === '/api/music/stream') return handleMusicStream(req, res, url)
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return serveFile(req, res, join(PUBLIC_DIR, 'index.html'))
    }
    if (url.pathname.startsWith('/media/')) {
      const file = resolveMedia(url.pathname)
      if (file) return serveFile(req, res, file)
      return json(res, 404, { error: 'not_found' })
    }
    if (url.pathname.startsWith('/assets/')) {
      const rel = decodeURIComponent(url.pathname.slice('/assets/'.length))
      const file = resolve(ASSETS_DIR, rel)
      if (!file.startsWith(resolve(ASSETS_DIR))) return json(res, 403, { error: 'forbidden' })
      if (serveFile(req, res, file)) return
      return json(res, 404, { error: 'not_found' })
    }
    if (url.pathname.startsWith('/fallback/')) {
      const rel = decodeURIComponent(url.pathname.slice('/fallback/'.length))
      const file = resolve(ASSETS_DIR, 'fallback', rel)
      if (!file.startsWith(resolve(ASSETS_DIR, 'fallback'))) return json(res, 403, { error: 'forbidden' })
      if (serveFile(req, res, file)) return
      return json(res, 404, { error: 'not_found' })
    }
    if (url.pathname.startsWith('/assets/fallback/')) {
      const rel = decodeURIComponent(url.pathname.slice('/assets/fallback/'.length))
      const file = resolve(ASSETS_DIR, 'fallback', rel)
      if (serveFile(req, res, file)) return
      return json(res, 404, { error: 'not_found' })
    }
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '')
    const file = resolve(PUBLIC_DIR, rel)
    if (!file.startsWith(resolve(PUBLIC_DIR))) return json(res, 403, { error: 'forbidden' })
    if (serveFile(req, res, file)) return
    return json(res, 404, { error: 'not_found' })
  } catch (error) {
    logError('http_failed', error, { path: url.pathname })
    if (!res.headersSent) json(res, 500, { error: 'internal_error' })
    else try { res.end() } catch {}
  }
})

const wss = new WebSocketServer({ noServer: true })
const asrWss = new WebSocketServer({ noServer: true })

wss.on('connection', (ws) => {
  let session = null
  let turnSeq = 0

  const send = (obj) => {
    try { if (ws.readyState === 1) ws.send(JSON.stringify(obj)) } catch {}
  }
  const rawSend = (obj) => {
    try { if (ws.readyState === 1) ws.send(JSON.stringify(obj)) } catch {}
  }
  const ready = () => {
    if (!session) return
    send({ type: 'ready', sessionId: session.id, ageBand: session.ageBand, mode: session.mode || 'legacy', autoAdvance: Boolean(session.autoAdvance), capabilities: capabilities(), config: publicConfig() })
  }

  // ── 导演模式：安静时由节目单主动接话（默认关，验收页可开）──────────
  let idleTimer = null
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null } }

  const offerIdle = (force = false) => {
    if (!session || session.turnInFlight || session.mode !== 'director') return false
    if (ws.readyState !== 1) return false
    session.trip = session.trip || createTrip()
    const offer = nextIdleOffer(session.trip)
    if (!offer) return false
    if (!force && !offer.due) return false
    const text = IDLE_OFFER_TEXT[offer.slot.kind] || IDLE_OFFER_TEXT.chat
    send({ type: 'plan', trigger: 'slot', plan: { kind: offer.slot.kind, reason: 'program.slot', params: { offer: true, slot: offer.slot.id }, expectMin: 0.3 }, budget: { imagesLeft: imagesLeft(session.trip) } })
    send({ type: 'state', phase: 'speaking' })
    send({ type: 'assistant_delta', text })
    send({ type: 'assistant_done', text, fastPath: false })
    send({ type: 'speak', text })
    send({ type: 'done' })
    send({ type: 'trip', trip: tripView(session.trip) })
    session.trip.lastAdvanceAt = Date.now()
    session.trip.lastEndMin = elapsedMin(session.trip)
    return true
  }

  const scheduleIdle = () => {
    clearIdle()
    if (!session || session.mode !== 'director' || !session.autoAdvance) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      try { offerIdle(false) } catch {}
      scheduleIdle()
    }, 20000)
    idleTimer.unref?.()
  }

  ws.on('message', (data) => {
    let message
    try { message = JSON.parse(data.toString('utf8')) } catch { return }
    clearIdle()
    if (message.type === 'hello') {
      session = sessions.get(String(message.sessionId || randomUUID()))
      session.ws = ws
      session.sendRaw = rawSend
      if (['3-5', '6-8', '9-10'].includes(message.ageBand)) session.ageBand = message.ageBand
      if (typeof message.city === 'string' && message.city.trim()) session.city = message.city.trim().slice(0, 20)
      if (message.mode === 'director' || message.mode === 'legacy') session.mode = message.mode
      if (typeof message.autoAdvance === 'boolean') session.autoAdvance = message.autoAdvance
      if (session.mode === 'director') { session.trip = session.trip || createTrip(); ensureProgram(session.trip) }
      ready()
      scheduleIdle()
      return
    }
    if (!session) {
      session = sessions.create()
      session.ws = ws
      session.sendRaw = rawSend
      ready()
    }
    if (message.type === 'set_age' && ['3-5', '6-8', '9-10'].includes(message.ageBand)) {
      session.ageBand = message.ageBand
      send({ type: 'age_changed', ageBand: session.ageBand })
      return
    }
    if (message.type === 'set_city' && typeof message.city === 'string') {
      session.city = message.city.trim().slice(0, 20)
      send({ type: 'city_changed', city: session.city })
      return
    }
    if (message.type === 'set_mode') {
      session.mode = message.mode === 'director' ? 'director' : 'legacy'
      if (session.mode === 'director') { session.trip = session.trip || createTrip(); ensureProgram(session.trip) }
      send({ type: 'mode_changed', mode: session.mode })
      scheduleIdle()
      return
    }
    if (message.type === 'set_auto') {
      session.autoAdvance = Boolean(message.on)
      send({ type: 'auto_changed', on: session.autoAdvance })
      scheduleIdle()
      return
    }
    if (message.type === 'trip.idle') {
      const ok = offerIdle(true)
      if (!ok) send({ type: 'trip', trip: session.trip ? tripView(session.trip) : null })
      return
    }
    if (message.type === 'trip.get') {
      send({ type: 'trip', trip: session.trip ? tripView(session.trip) : null })
      return
    }
    if (message.type === 'reset') {
      resetSession(session)
      session.trip = null
      send({ type: 'reset_done' })
      ready()
      return
    }
    if (message.type === 'interrupt') {
      session.abort?.abort(new Error('用户打断'))
      send({ type: 'state', phase: 'idle' })
      return
    }
    if (message.type === 'user_text') {
      const text = String(message.text || '').trim().slice(0, 300)
      if (!text) return
      // 记忆由服务端从 data/local_db.json 读，浏览器不再上传
      const memory = memoryStore.promptLines()
      session.abort?.abort(new Error('新的一轮'))
      const seq = ++turnSeq
      const controller = new AbortController()
      session.abort = controller
      const guardedSend = (obj) => { if (seq === turnSeq) send(obj) }
      // 记下这一轮画了什么：改画时要基于上一张的提示词，而不是重新画一张
      const recordedSend = (obj) => {
        try {
          if (session.mode === 'director' && session.trip) {
            if (obj.type === 'react' && obj.phase === 'action' && obj.tool === 'draw_image' && obj.args && obj.args.prompt) {
              session.trip.lastPrompt = String(obj.args.prompt)
            }
            if (obj.type === 'media' && obj.kind === 'image' && obj.url) session.trip.lastImage = obj.url
          }
        } catch {}
        guardedSend(obj)
      }
      session.turnInFlight = true
      send({ type: 'state', phase: 'thinking' })
      runTurn(session, text, recordedSend, controller.signal, memory)
        .catch(error => {
          if (!controller.signal.aborted) {
            logError('turn_failed', error)
            guardedSend({ type: 'error', code: 'turn_failed', friendly: '奇奇刚才没听清，我们再说一次好不好？' })
          }
        })
        .finally(() => {
          if (seq === turnSeq) {
            session.turnInFlight = false
            session.abort = null
            send({ type: 'state', phase: 'idle' })
            if (session.mode === 'director' && session.trip) {
              session.trip.lastEndMin = elapsedMin(session.trip)
              coverUntil(session.trip, session.trip.lastEndMin)
              send({ type: 'trip', trip: tripView(session.trip) })
              scheduleIdle()
            }
          }
        })
    }
  })
  ws.on('close', () => {
    clearIdle()
    session?.abort?.abort(new Error('连接关闭'))
    if (session) session.ws = null
  })
  ws.on('error', () => {})
})

asrWss.on('connection', (ws) => { attachAsr(ws) })

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://' + (req.headers.host || '127.0.0.1'))
  if (url.pathname === '/ws') {
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
  } else if (url.pathname === '/ws/asr') {
    asrWss.handleUpgrade(req, socket, head, ws => asrWss.emit('connection', ws, req))
  } else {
    socket.destroy()
  }
})

ensureDirs()
cleanupMedia()
setInterval(cleanupMedia, 60 * 60 * 1000).unref?.()
setInterval(() => sessions.sweep(), 10 * 60 * 1000).unref?.()

let port = config.port
function start() {
  server.listen(port, config.host, () => {
    const keys = keyStatus()
    console.log('')
    console.log('  奇奇 · 小恐龙陪伴助手')
    console.log('  http://' + config.host + ':' + port)
    console.log('  text=' + (keys.arkPlan ? 'ok' : 'MISSING') + '  image=' + (keys.arkPlan ? 'ok' : 'MISSING') + '  video=' + (keys.minimax ? 'ok' : 'MISSING') + '  tts=' + (keys.volcSpeech ? 'ok' : 'MISSING') + '  asr=' + (keys.volcSpeech ? 'ok' : 'MISSING'))
    console.log('')
    log('server_start', { port, keys: keyStatus() })
  })
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE' && port < config.port + 5) {
      port += 1
      start()
    } else {
      console.error(error)
      process.exitCode = 1
    }
  })
}
start()

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './config.js'
import { log, logError } from './log.js'

// Meting-Agent 是一个 stdio MCP 服务：它自己会去网易云/QQ音乐/酷狗/酷我取数据。
// 这里只实现协议里我们要用的那一小段（initialize + tools/call），
// 不引第三方 SDK，因为奇奇主项目一直是零依赖的。
const ENTRY = join(ROOT, 'vendor', 'meting', 'node_modules', '@eldment', 'meting-agent', 'src', 'index.js')
const PROTOCOL = '2025-06-18'
const IDLE_MS = 90_000
const PLATFORM_ORDER = ['netease', 'tencent', 'kugou', 'kuwo']

let child = null
let readyPromise = null
let nextId = 1
let stdoutBuffer = ''
let stderrTail = ''
const pending = new Map()
let idleTimer = null

export function metingAvailable() {
  return existsSync(ENTRY)
}

function writeMessage(message) {
  if (!child || !child.stdin.writable) return false
  try {
    child.stdin.write(JSON.stringify(message) + '\n')
    return true
  } catch (error) {
    logError('meting_write_failed', error)
    return false
  }
}

function settle(id, fn) {
  const entry = pending.get(id)
  if (!entry) return
  pending.delete(id)
  clearTimeout(entry.timer)
  fn(entry)
}

function handleLine(line) {
  const text = line.trim()
  if (!text) return
  let message
  try {
    message = JSON.parse(text)
  } catch {
    // 服务如果往 stdout 打日志，别让一行脏数据毁掉整条会话。
    log('meting_stdout_noise', { text: text.slice(0, 120) })
    return
  }
  if (message.id === undefined || message.id === null) return
  if (message.error) {
    const error = new Error(message.error.message || 'meting error')
    error.code = message.error.code
    settle(message.id, (entry) => entry.reject(error))
    return
  }
  settle(message.id, (entry) => entry.resolve(message.result))
}

function destroy(reason) {
  const pid = child?.pid
  if (child) {
    try { child.kill() } catch {}
  }
  child = null
  readyPromise = null
  stdoutBuffer = ''
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error('meting stopped: ' + (reason || 'unknown')))
  }
  pending.clear()
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  if (pid) log('meting_stopped', { pid, reason: reason || '' })
}

function scheduleIdleShutdown() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (pending.size === 0) destroy('idle')
  }, IDLE_MS)
  if (idleTimer.unref) idleTimer.unref()
}

function start() {
  if (readyPromise) return readyPromise
  if (!metingAvailable()) {
    readyPromise = Promise.reject(new Error('meting not installed'))
    readyPromise.catch(() => {})
    return readyPromise
  }
  child = spawn(process.execPath, [ENTRY], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'production' },
    windowsHide: true,
  })
  stderrTail = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk
    let index = stdoutBuffer.indexOf('\n')
    while (index >= 0) {
      const line = stdoutBuffer.slice(0, index)
      stdoutBuffer = stdoutBuffer.slice(index + 1)
      handleLine(line)
      index = stdoutBuffer.indexOf('\n')
    }
    if (stdoutBuffer.length > 1_000_000) stdoutBuffer = ''
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000)
  })
  child.on('exit', (code, signal) => {
    const wasReady = Boolean(readyPromise)
    const detail = stderrTail.trim().slice(-300)
    if (wasReady && code !== 0) logError('meting_exited', new Error('meting exit ' + (code ?? signal)), { detail })
    destroy('exit:' + (code ?? signal))
  })
  child.on('error', (error) => {
    logError('meting_spawn_failed', error)
    destroy('spawn-error')
  })

  readyPromise = (async () => {
    const init = await request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'qiqi', version: '1.0.0' },
    }, 15_000, 'initialize')
    writeMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })
    log('meting_ready', { server: init?.serverInfo?.name || '', version: init?.serverInfo?.version || '' })
    return init
  })()
  readyPromise.catch(() => { destroy('init-failed') })
  return readyPromise
}

function request(method, params, ms, label) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      const entry = pending.get(id)
      if (!entry) return
      pending.delete(id)
      reject(new Error('meting timeout: ' + (label || method)))
    }, ms)
    if (timer.unref) timer.unref()
    pending.set(id, { resolve, reject, timer })
    if (!writeMessage({ jsonrpc: '2.0', id, method, params })) {
      settle(id, (entry) => entry.reject(new Error('meting unavailable')), null)
    }
  })
}

async function callTool(name, args, ms) {
  await start()
  const result = await request('tools/call', { name, arguments: args }, ms, name)
  const text = result?.content?.find((item) => item?.type === 'text')?.text
  if (!text) throw new Error('meting empty result: ' + name)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error('meting bad result: ' + name + ' · ' + String(text).slice(0, 160))
  }
  if (body.ok === false) throw new Error(body.message || ('meting ' + name + ' failed'))
  return body
}

export async function callMeting(name, args, ms = 8000) {
  return callTool(name, args, ms)
}

export function shutMeting() {
  destroy('shutdown')
}

function cleanLyric(raw) {
  const text = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter(Boolean)
  // 纯 LRC 元信息行（作词/作曲等）也留着——对孩子无害，而且能念。
  return text.join('\n').slice(0, 1200)
}

function variants(query) {
  const value = String(query || '').replace(/[《》"'“”]/g, '').trim()
  if (!value) return []
  const list = [value]
  if (/^(儿歌|童谣|儿童歌曲|宝宝歌)/.test(value)) {
    list.push('儿歌 经典')
    list.push('小星星')
  } else if (/送|给.*听|听.*歌/.test(value) && value.length > 8) {
    list.push(value.slice(0, 12))
  }
  return list
}

// 曲库是全网曲库，会混进不适合孩子的内容和八竿子打不着的歌。
// 这一层是奇奇的守门员：不合适的直接丢，不相关的也丢。
const BLOCK_RE = /explicit|uncensored|18\+|成人|色情|黄片|嫖娼|骚|bitch|fuck|shit|nigga|rape/i
const GENRE_RE = /^(儿歌|童谣|儿童歌曲|宝宝歌|儿歌大全|摇篮曲|睡前音乐|轻音乐|哄睡)$/

function haystack(item) {
  return [item.name, item.album, (item.artist || []).join(' ')].join(' ').toLowerCase()
}

function isBlocked(item) {
  return BLOCK_RE.test(haystack(item))
}

function relevance(item, keyword) {
  const query = String(keyword || '').toLowerCase().replace(/\s+/g, '')
  if (!query) return 0
  const hay = haystack(item).replace(/\s+/g, '')
  if (hay.includes(query)) return 2
  if (GENRE_RE.test(query)) return 1
  const tokens = []
  for (let i = 0; i < query.length - 1; i += 1) {
    if (/[\u4e00-\u9fff]/.test(query[i]) && /[\u4e00-\u9fff]/.test(query[i + 1])) tokens.push(query.slice(i, i + 2))
  }
  for (const word of query.split(/[^a-z0-9]+/)) {
    if (word.length >= 3) tokens.push(word)
  }
  if (!tokens.length) return 0
  // 英文/数字片段辨识度很高：孩子说了"zzzz"就得真有 zzzz，别拿中文歌凑数。
  const latin = tokens.filter((token) => /^[a-z0-9]+$/.test(token))
  if (latin.length && !latin.some((token) => hay.includes(token))) return 0
  // 只对上一两个字不算"搜到了"：孩子说一句"zzzz不存在的歌名"，
  // 不该因为歌名里有个 zzzz 就放一首不相干的歌。
  const hits = tokens.filter((token) => hay.includes(token)).length
  return hits / tokens.length >= 0.5 ? 1 : 0
}

async function searchOne(platform, keyword, ms) {
  const body = await callTool('search', { platform, keyword, limit: 6 }, ms)
  const items = Array.isArray(body.data) ? body.data : []
  return items
    .filter((item) => item && item.name && item.id !== undefined && item.id !== '')
    .map((item) => ({ ...item, source: item.source || platform }))
    .filter((item) => !isBlocked(item))
    .filter((item) => relevance(item, keyword) > 0)
}

// 一场对话里"再放一次"很常见，但平台给的播放链接带时效，
// 所以缓存只留 5 分钟，超时就重新解析。
const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE_MAX = 24
const cache = new Map()

function cacheGet(key) {
  const hit = cache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  return hit.value
}

function cacheSet(key, value) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { at: Date.now(), value })
}

function kidsFriendly(item) {
  // 3-5 岁的孩子听到"DJ版/慢速版"很出戏，优先干净的儿歌版本。
  const text = [item.name, item.album, (item.artist || []).join('')].join(' ')
  if (/DJ|翻唱|伴奏|纯音乐|remix|慢速|片段/i.test(text)) return -1
  if (/儿歌|童谣|儿童|宝宝|幼儿园|启蒙/i.test(text)) return 1
  return 0
}

/**
 * 孩子说"放孤勇者/来首儿歌"时，先去真实曲库找，找到再取播放链接和歌词。
 * 4 个平台并行搜，按 netease → tencent → kugou → kuwo 的优先级逐个试链接。
 * 匿名态下只有 netease / kuwo 通常能拿到直链，另外两个要 Cookie。
 */
export async function resolveSong(query, { deadline = 12_000 } = {}) {
  if (!metingAvailable()) return { ok: false, reason: 'not-installed' }
  const startedAt = Date.now()
  const left = (reserve = 0) => Math.max(600, deadline - (Date.now() - startedAt) - reserve)

  const keywords = variants(query)
  if (!keywords.length) return { ok: false, reason: 'empty-query' }

  const cacheKey = keywords[0]
  const cached = cacheGet(cacheKey)
  if (cached) return { ...cached, cached: true }

  // 有的歌搜得到、匿名却拿不到直链；这时把歌词留下来，让奇奇念给孩子听。
  let lyricsOnly = null

  for (const keyword of keywords) {
    const searches = await Promise.allSettled(
      PLATFORM_ORDER.map((platform) => searchOne(platform, keyword, Math.min(left(4000), 6000))),
    )
    const byPlatform = new Map()
    searches.forEach((outcome, index) => {
      if (outcome.status !== 'fulfilled') return
      const platform = PLATFORM_ORDER[index]
      byPlatform.set(platform, outcome.value.slice(0, 4))
    })
    if (!byPlatform.size) continue

    for (const platform of PLATFORM_ORDER) {
      const items = (byPlatform.get(platform) || []).slice().sort((a, b) => kidsFriendly(b) - kidsFriendly(a))
      for (const target of items.slice(0, 2)) {
        if (left() < 1200) break
        try {
          // 网易云的 id 是数字，MCP 的 schema 只收字符串，别看错。
          const urlBody = await callTool('url', {
            platform,
            id: String(target.url_id ?? target.id),
            br: 128,
          }, Math.min(left(700), 6000))
          const playUrl = urlBody?.data?.url
          if (!playUrl) {
            if (!lyricsOnly) {
              try {
                const lyricBody = await callTool('lyric', {
                  platform,
                  id: String(target.lyric_id ?? target.id),
                }, Math.min(left(), 4000))
                const lyrics = cleanLyric(lyricBody?.data?.lyric)
                if (lyrics) {
                  lyricsOnly = {
                    title: target.name,
                    artist: (target.artist || []).join('/'),
                    album: target.album || '',
                    source: platform,
                    id: platform + ':' + String(target.id),
                    url: '',
                    lyrics,
                    duration: 0,
                  }
                }
              } catch (error) {
                logError('meting_lyric_failed', error, { platform, title: target.name })
              }
            }
            continue
          }
          let lyrics = ''
          try {
            const lyricBody = await callTool('lyric', {
              platform,
              id: String(target.lyric_id ?? target.id),
            }, Math.min(left(), 4000))
            lyrics = cleanLyric(lyricBody?.data?.lyric)
          } catch (error) {
            logError('meting_lyric_failed', error, { platform })
          }
          const result = {
            ok: true,
            provider: 'meting:' + platform,
            track: {
              title: target.name,
              artist: (target.artist || []).join('/'),
              album: target.album || '',
              source: platform,
              id: platform + ':' + String(target.id),
              url: playUrl,
              lyrics,
              duration: 0,
            },
            elapsedMs: Date.now() - startedAt,
          }
          cacheSet(cacheKey, result)
          return result
        } catch (error) {
          logError('meting_url_failed', error, { platform, title: target.name })
        }
      }
    }
  }
  if (lyricsOnly) {
    const result = { ok: false, reason: 'no-url', track: lyricsOnly, elapsedMs: Date.now() - startedAt }
    cacheSet(cacheKey, result)
    return result
  }
  return { ok: false, reason: 'not-found', elapsedMs: Date.now() - startedAt }
}

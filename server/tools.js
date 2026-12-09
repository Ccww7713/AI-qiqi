import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { config, ASSETS_DIR } from './config.js'
import { getKeys } from './credentials.js'
import { log, logError } from './log.js'
import { saveImage, saveVideo, readJsonFile } from './media.js'
import { chooseSticker } from './safety.js'
import { resolveSong } from './meting.js'
import { proxyMusicUrl } from './music-stream.js'
import { resolveMusicQuery } from './music-intent.js'
import { tellStory } from './story.js'
import { rateLimit, prune } from './sessions.js'

const STYLE = '儿童绘本插画风格，圆润可爱，柔和明亮的色彩，简洁背景，无文字，无恐怖暴力内容。'
const MUSIC_FILE = join(ASSETS_DIR, 'music', 'library.json')

function timeoutSignal(ms, outer) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('请求超时')), ms)
  const onAbort = () => ctrl.abort(outer?.reason || new Error('已取消'))
  if (outer?.aborted) ctrl.abort(outer.reason || new Error('已取消'))
  else outer?.addEventListener('abort', onAbort, { once: true })
  return {
    signal: ctrl.signal,
    cleanup: () => { clearTimeout(timer); outer?.removeEventListener('abort', onAbort) },
  }
}

async function request(url, options = {}, ms = 10000, outer) {
  const { signal, cleanup } = timeoutSignal(ms, outer)
  try {
    const res = await fetch(url, { ...options, signal })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const error = new Error('HTTP ' + res.status + ' ' + text.slice(0, 300))
      error.status = res.status
      error.body = text
      throw error
    }
    return res
  } finally {
    cleanup()
  }
}

async function download(url, ms = 20000, outer) {
  const res = await request(url, {}, ms, outer)
  const type = res.headers.get('content-type') || 'application/octet-stream'
  return { buffer: Buffer.from(await res.arrayBuffer()), type }
}

function sticker(prompt, reason = '') {
  const file = chooseSticker(prompt)
  return {
    ok: true,
    provider: 'local-sticker',
    degraded: true,
    url: '/fallback/' + file,
    caption: '画笔打盹了，先看奇奇的小贴纸。',
    reason,
    message: '画笔打盹了，先看奇奇的小贴纸。',
  }
}

async function imageTool(args, ctx) {
  const prompt = String(args.prompt || '').trim().slice(0, 300)
  if (!prompt) return { ok: false, provider: 'none', message: '没有想画的内容' }
  if (/(血腥|恐怖|裸体|色情|暴力|刀|枪)/.test(prompt)) {
    return { ok: false, provider: 'none', message: '这个奇奇不能画，我们画点开心的吧。', degraded: false }
  }
  if (!ctx.keys.arkPlan) return sticker(prompt, '没有配置图片 Key')
  if (!rateLimit(ctx.session, 'images', config.maxImagesPer10Min)) {
    return { ok: false, provider: 'none', message: '今天画画名额用完啦，我们下次再画。' }
  }
  // 告诉前端"开始画了"，回答区先摆一块占位，别让孩子干等一个空舞台。
  if (typeof ctx.send === 'function') ctx.send({ type: 'image_pending', provider: 'seedream', caption: '奇奇正在画…' })
  const body = {
    model: config.imageModel,
    prompt: prompt + ' ' + STYLE,
    size: '1024x1024',
    response_format: 'url',
    output_format: 'png',
    watermark: false,
  }
  try {
    let res
    try {
      res = await request(config.arkPlanBase.replace(/\/+$/, '') + '/images/generations', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + ctx.keys.arkPlan, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, 25000, ctx.signal)
    } catch (error) {
      if (error.status === 400 && /size|分辨率/i.test(String(error.body))) {
        body.size = '2K'
        res = await request(config.arkPlanBase.replace(/\/+$/, '') + '/images/generations', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + ctx.keys.arkPlan, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }, 25000, ctx.signal)
      } else throw error
    }
    const data = await res.json()
    const row = Array.isArray(data.data) ? data.data[0] : null
    if (!row) throw new Error('图片接口没有返回数据')
    let buffer, type
    if (row.b64_json) {
      buffer = Buffer.from(row.b64_json, 'base64')
      type = body.output_format === 'jpeg' ? 'image/jpeg' : 'image/png'
    } else if (row.url) {
      const downloaded = await download(row.url, 20000, ctx.signal)
      buffer = downloaded.buffer
      type = downloaded.type
    } else throw new Error('图片接口没有返回 url/b64_json')
    const url = saveImage(buffer, type)
    log('image_ok', { ms: Date.now(), bytes: buffer.length })
    return { ok: true, provider: 'seedream', degraded: false, url, prompt, caption: '奇奇画好啦！' }
  } catch (error) {
    logError('image_failed', error)
    return sticker(prompt, error.message)
  }
}

function explicitVideo(text) {
  const value = String(text || '')
  if (/会动的|动起来/.test(value)) return true
  if (/(想看|给我看|让我看|放|来)(一个|一段|个|段)?(动画|视频)/.test(value)) return true
  if (/看(动画|视频)/.test(value)) return true
  return false
}

async function pollVideo(taskId, ctx) {
  const deadline = Date.now() + 3 * 60 * 1000
  const base = config.minimaxBase.replace(/\/+$/, '') + '/v2/query/video_generation/' + encodeURIComponent(taskId)
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5000))
    try {
      const res = await request(base, {
        headers: { authorization: 'Bearer ' + ctx.keys.minimax },
      }, 15000)
      const data = await res.json()
      const task = data.task || data
      const status = String(task.status || 'unknown')
      if (status === 'succeeded') {
        const videoUrl = task?.content?.url || task?.content?.video_url
        if (!videoUrl) throw new Error('视频成功但没有返回 url')
        const downloaded = await download(videoUrl, 120000)
        const url = saveVideo(downloaded.buffer, downloaded.type)
        ctx.session.pendingVideos.delete(taskId)
        const sendVideo = ctx.videoSend || ctx.send
        sendVideo({ type: 'video_ready', taskId, url, provider: 'minimax' })
        log('video_ready', { taskId, bytes: downloaded.buffer.length })
        return
      }
      if (status === 'failed' || status === 'cancelled') {
        throw new Error(task?.error?.message || '视频任务失败')
      }
    } catch (error) {
      logError('video_poll_failed', error, { taskId })
      ctx.session.pendingVideos.delete(taskId)
      const sendVideo = ctx.videoSend || ctx.send
      sendVideo({ type: 'video_failed', taskId, provider: 'minimax', message: '动画迷路了，我们先听奇奇讲。', fallback: 'mascot-dance' })
      return
    }
  }
  ctx.session.pendingVideos.delete(taskId)
  const sendVideo = ctx.videoSend || ctx.send
  sendVideo({ type: 'video_failed', taskId, provider: 'minimax', message: '动画还在路上，我们先听奇奇讲。', fallback: 'mascot-dance' })
}

async function videoTool(args, ctx) {
  const prompt = String(args.prompt || '').trim().slice(0, 300)
  if (!prompt) return { ok: false, provider: 'none', message: '没有想看的动画内容' }
  if (!explicitVideo(ctx.turnText)) {
    return { ok: false, provider: 'none', degraded: false, message: '孩子没有明确要求看动画，不要主动生成视频。' }
  }
  if (!rateLimit(ctx.session, 'videos', config.maxVideosPer10Min)) {
    return { ok: false, provider: 'none', message: '今天动画名额用完啦，我们明天再看。' }
  }
  if (!ctx.keys.minimax) {
    return { ok: true, provider: 'local-animation', degraded: true, animation: 'mascot-dance', message: '动画迷路了，先看奇奇跳舞。' }
  }
  const body = {
    model: config.videoModel,
    content: [{ type: 'text', text: prompt }],
    resolution: '768P',
    duration: 4,
    ratio: '16:9',
    generate_audio: true,
  }
  try {
    const res = await request(config.minimaxBase.replace(/\/+$/, '') + '/v2/video_generation', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + ctx.keys.minimax, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, 10000, ctx.signal)
    const data = await res.json()
    const taskId = String(data.task_id || data?.task?.id || data.id || '')
    if (!taskId) throw new Error('视频接口没有返回 taskId')
    ctx.session.pendingVideos.set(taskId, { startedAt: Date.now(), prompt })
    ctx.send({ type: 'video_pending', taskId, provider: 'minimax', eta: '1-3 分钟' })
    pollVideo(taskId, ctx).catch(error => logError('video_poll_uncaught', error, { taskId }))
    log('video_created', { taskId })
    return { ok: true, provider: 'minimax', degraded: false, taskId, status: 'queued', eta: '1-3 分钟' }
  } catch (error) {
    logError('video_failed', error)
    return { ok: true, provider: 'local-animation', degraded: true, animation: 'mascot-dance', message: '动画迷路了，先看奇奇跳舞。' }
  }
}

async function searchTool(args, ctx) {
  let query = String(args.query || '').trim().slice(0, 80)
  if (!query) return { ok: false, provider: 'none', message: '没有想查的内容' }
  if (!rateLimit(ctx.session, 'searches', config.maxSearchesPer10Min)) {
    return { ok: false, provider: 'none', message: '今天查资料名额用完啦，我们明天再查。' }
  }
  const city = ctx.session?.city || config.city
  const weather = /天气|气温|下雨|冷不冷|热不热/.test(query)
  if (weather && !query.includes(city)) query = query + ' ' + city
  if (ctx.keys.deepseek) {
    try {
      const res = await request(config.searchUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + ctx.keys.deepseek, 'content-type': 'application/json' },
        body: JSON.stringify({ query, count: 5 }),
      }, 8000, ctx.signal)
      const data = await res.json()
      const results = (Array.isArray(data.results) ? data.results : []).slice(0, 5).map(row => ({
        title: String(row.title || '').slice(0, 120),
        summary: String(row.summary || row.snippet || '').slice(0, 500),
        date: row.date || '',
        url: row.url || '',
      })).filter(row => row.title || row.summary)
      if (results.length) {
        log('search_ok', { count: results.length })
        return { ok: true, provider: 'deepseek', degraded: false, query, results }
      }
    } catch (error) {
      logError('search_failed', error)
    }
  }
  if (weather) {
    try {
      const res = await request('https://wttr.in/' + encodeURIComponent(city) + '?format=%l:+%c+%t+%w&lang=zh', {}, 5000, ctx.signal)
      const text = (await res.text()).trim().slice(0, 300)
      if (text) {
        return { ok: true, provider: 'wttr', degraded: true, query, results: [{ title: city + '天气', summary: text, date: new Date().toISOString(), url: '' }] }
      }
    } catch (error) { logError('weather_fallback_failed', error) }
  }
  return { ok: false, provider: 'none', degraded: true, message: '奇奇现在查不到最新的，先用我知道的告诉你。' }
}

function pickMusic(mood, turnText) {
  const library = readJsonFile(MUSIC_FILE, { tracks: [] })
  const tracks = Array.isArray(library.tracks) ? library.tracks : []
  if (!tracks.length) return null
  const text = String(mood || '') + ' ' + String(turnText || '')
  const byTitle = tracks.find(track => text.includes(track.title) || text.includes(track.id))
  if (byTitle) return byTitle
  if (/睡前|安静|轻柔|摇篮/.test(text)) return tracks.find(t => /睡前|安静/.test(t.mood)) || tracks[0]
  if (/欢快|开心|跳舞/.test(text)) return tracks.find(t => /欢快/.test(t.mood)) || tracks[0]
  return tracks[0]
}

/**
 * 放歌：先问真实曲库（Meting-Agent），拿不到播放链接时退到“念歌词”，
 * 连歌都搜不到才放奇奇小乐队的本地曲，最后才是 WebAudio 哼一段。
 */
async function musicTool(args, ctx) {
  const rawQuery = String(args.query || args.keyword || args.song || '').trim()
  const mood = String(args.mood || '').trim()
  // 模型偶尔会编一个英文 query（实测出现过 "happy happy happy"），能看出来就退回孩子原话。
  const query = resolveMusicQuery(rawQuery, ctx?.turnText)
  const searchText = query || String(ctx?.turnText || '').trim() || mood

  if (searchText) {
    const found = await resolveSong(searchText, { deadline: 12_000 })
    if (found.ok) {
      log('music_meting', {
        query: searchText,
        provider: found.provider,
        title: found.track.title,
        ms: found.elapsedMs,
        cached: Boolean(found.cached),
      })
      return {
        ok: true,
        provider: found.provider,
        degraded: false,
        track: {
          ...found.track,
          url: proxyMusicUrl(found.track.url),
          sourceUrl: found.track.url,
          mood: mood || '欢快',
        },
      }
    }
    if (found.track && found.track.lyrics) {
      log('music_lyrics_only', { query: searchText, title: found.track.title, ms: found.elapsedMs })
      return {
        ok: true,
        provider: 'meting:lyrics',
        degraded: true,
        mode: 'lyrics',
        track: { ...found.track, mood: mood || '欢快' },
        message: '这首歌暂时放不了，奇奇把歌词念给你听。',
      }
    }
    log('music_meting_miss', { query: searchText, reason: found.reason })
  }

  const track = pickMusic(mood, ctx?.turnText)
  if (!track) {
    return { ok: true, provider: 'webaudio', degraded: true, track: { title: '小星星', id: 'twinkle', mood: '欢快', duration: 20, lyrics: '' }, message: '奇奇清唱给你听。' }
  }
  const file = join(ASSETS_DIR, 'music', track.file)
  const available = existsSync(file)
  return {
    ok: true,
    provider: available ? 'local' : 'webaudio',
    degraded: true,
    fallback: 'local-library',
    message: '曲库里没找到这首歌，先放奇奇小乐队的。',
    track: {
      title: track.title,
      id: track.id,
      mood: track.mood,
      duration: track.duration,
      lyrics: track.lyrics || '',
      url: available ? '/assets/music/' + track.file : '',
    },
  }
}

const PLACEHOLDERS = {
  car_setting: { capability: 'car_setting', message: '当前设备未接入车机设置' },
  screen_show: { capability: 'car_screen', message: '当前设备未接入车内屏幕' },
  camera_look: { capability: 'camera', message: '当前设备没有接入摄像头' },
  car_location: { capability: 'location', message: '当前设备没有接入车内定位' },
  contact_parent: { capability: 'parent_push', message: '家长端还没有接入，奇奇先陪你' },
}

function placeholderTool(name) {
  const info = PLACEHOLDERS[name]
  return { ok: true, provider: 'device', simulated: true, capability: info.capability, message: info.message }
}

// 故事插图：章节开始时后台画一张，画完补一条 media；不阻塞讲故事。
export async function illustrate(prompt, ctx = {}) {
  const text = String(prompt || '').trim()
  if (!text) return null
  const keys = ctx.keys || (await import('./credentials.js')).getKeys()
  const send = typeof ctx.send === 'function' ? ctx.send : null
  const quiet = send ? (msg) => { if (msg && msg.type !== 'image_pending') send(msg) } : undefined
  const result = await imageTool({ prompt: text }, { ...ctx, keys, send: quiet })
  if (result?.ok && result.url && result.provider === 'seedream' && send) {
    send({ type: 'media', kind: 'image', url: result.url, caption: result.caption || '奇奇画的', provider: result.provider, degraded: Boolean(result.degraded) })
  }
  return result
}

export function compactResult(result) {
  if (!result) return result
  const copy = { ...result }
  delete copy.prompt
  delete copy.caption
  if (copy.track) {
    copy.track = {
      title: copy.track.title,
      artist: copy.track.artist || '',
      url: copy.track.url,
      lyrics: String(copy.track.lyrics || '').slice(0, 240),
      duration: copy.track.duration,
    }
  }
  if (Array.isArray(copy.results)) {
    copy.results = copy.results.map(row => ({ title: row.title, summary: String(row.summary || '').slice(0, 400), date: row.date }))
  }
  return copy
}

export async function executeTool(name, args, ctx) {
  const tool = String(name || '').trim()
  if (Object.prototype.hasOwnProperty.call(PLACEHOLDERS, tool)) return placeholderTool(tool)
  if (tool === 'draw_image') return imageTool(args || {}, ctx)
  if (tool === 'make_video') return videoTool(args || {}, ctx)
  if (tool === 'web_search') return searchTool(args || {}, ctx)
  if (tool === 'play_music') return musicTool(args || {}, ctx)
  if (tool === 'tell_story') return tellStory({ text: ctx.turnText || '' })
  return { ok: false, provider: 'none', message: '奇奇没有这个工具：' + tool }
}

export function toolNames() {
  return ['draw_image', 'make_video', 'web_search', 'play_music', 'tell_story', ...Object.keys(PLACEHOLDERS)]
}

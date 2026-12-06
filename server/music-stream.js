import { Readable } from 'node:stream'
import { logError } from './log.js'

// 只代理音乐 CDN，别让它变成一个开放代理。
const ALLOWED_HOSTS = [
  /(^|\.)music\.126\.net$/i,
  /(^|\.)music\.163\.com$/i,
  /(^|\.)qq\.com$/i,
  /(^|\.)kugou\.com$/i,
  /(^|\.)kgimg\.com$/i,
  /(^|\.)kuwo\.cn$/i,
]

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export function isAllowedMusicUrl(value) {
  try {
    const target = new URL(String(value || ''))
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
    return ALLOWED_HOSTS.some((pattern) => pattern.test(target.hostname))
  } catch {
    return false
  }
}

export function proxyMusicUrl(value) {
  const raw = String(value || '')
  if (!raw) return ''
  // 本地曲库（/assets/...）本来就是同源，不用绕。
  if (raw.startsWith('/')) return raw
  return '/api/music/stream?u=' + encodeURIComponent(raw)
}

/**
 * 曲库给的直链多半是 http://，而 127.0.0.1 在浏览器眼里是安全上下文，
 * http 音频会被当成混合内容直接拦掉（MEDIA_ELEMENT_ERROR: ... URL safety check）。
 * 走同源代理既绕开限制，也顺手把 Referer/UA 这些 CDN 想要的头带上。
 */
export async function handleMusicStream(req, res, url) {
  const raw = url.searchParams.get('u')
  if (!raw || !isAllowedMusicUrl(raw)) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('bad music url')
    return
  }
  const headers = { 'User-Agent': UA, Referer: 'https://music.163.com/' }
  if (req.headers.range) headers.Range = req.headers.range
  try {
    const upstream = await fetch(raw, { headers, redirect: 'follow' })
    if (!upstream.ok && upstream.status !== 206) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('upstream ' + upstream.status)
      return
    }
    const out = {
      'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
      'Cache-Control': 'no-store',
      'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
    }
    const length = upstream.headers.get('content-length')
    if (length) out['Content-Length'] = length
    const contentRange = upstream.headers.get('content-range')
    if (contentRange) out['Content-Range'] = contentRange
    res.writeHead(upstream.status, out)
    if (!upstream.body) { res.end(); return }
    const stream = Readable.fromWeb(upstream.body)
    stream.on('error', () => { try { res.destroy() } catch {} })
    // 浏览器中途断开（换歌/刷新）时把上游也拆掉；别去 cancel 一个已经被 fromWeb 接管的流，
    // 那会抛 ERR_INVALID_STATE 把整个服务带走。
    res.on('close', () => { try { stream.destroy() } catch {} })
    stream.pipe(res)
  } catch (error) {
    logError('music_stream_failed', error, { host: (() => { try { return new URL(raw).hostname } catch { return '' } })() })
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    try { res.end() } catch {}
  }
}

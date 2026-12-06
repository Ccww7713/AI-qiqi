import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { DATA_DIR, MEDIA_DIR } from './config.js'

export function ensureDirs() {
  for (const kind of ['images', 'videos']) mkdirSync(join(MEDIA_DIR, kind), { recursive: true })
}

export function saveMedia(kind, buffer, ext) {
  const dir = join(MEDIA_DIR, kind)
  mkdirSync(dir, { recursive: true })
  const name = Date.now() + '-' + randomBytes(4).toString('hex') + (ext.startsWith('.') ? ext : '.' + ext)
  writeFileSync(join(dir, name), buffer)
  return '/media/' + kind + '/' + name
}

export function saveImage(buffer, contentType = 'image/png') {
  const ext = /jpeg|jpg/.test(contentType) ? '.jpg' : /webp/.test(contentType) ? '.webp' : '.png'
  return saveMedia('images', buffer, ext)
}

export function saveVideo(buffer, contentType = 'video/mp4') {
  const ext = /webm/.test(contentType) ? '.webm' : '.mp4'
  return saveMedia('videos', buffer, ext)
}

export function resolveMedia(urlPath) {
  const clean = decodeURIComponent(String(urlPath || '').split('?')[0])
  if (!clean.startsWith('/media/')) return null
  const rel = clean.slice('/media/'.length)
  const target = resolve(MEDIA_DIR, rel)
  if (!target.startsWith(resolve(MEDIA_DIR) + sep)) return null
  try {
    const stat = statSync(target)
    if (!stat.isFile()) return null
    return target
  } catch { return null }
}

export function cleanupMedia(maxAgeMs = 24 * 60 * 60 * 1000) {
  const now = Date.now()
  for (const kind of ['images', 'videos']) {
    const dir = join(MEDIA_DIR, kind)
    let names = []
    try { names = readdirSync(dir) } catch { continue }
    for (const name of names) {
      const file = join(dir, name)
      try {
        if (now - statSync(file).mtimeMs > maxAgeMs) unlinkSync(file)
      } catch {}
    }
  }
}

export function readJsonFile(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

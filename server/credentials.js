import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DSH_HOME } from './config.js'

const FILE = join(DSH_HOME, '.credentials.yaml')
const REFS = [
  'AIHUB_ARK_PLAN_API_KEY',
  'AIHUB_DEEPSEEK_API_KEY',
  'AIHUB_MINIMAX_API_KEY',
  'AIHUB_VOLC_SPEECH_API_KEY',
]

let cache = { mtime: 0, refs: {} }

function readRefs() {
  try {
    const mtime = statSync(FILE).mtimeMs
    if (mtime === cache.mtime) return cache.refs
    const text = readFileSync(FILE, 'utf8')
    const refs = {}
    let inRefs = false
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*refs:\s*$/.test(line)) { inRefs = true; continue }
      if (!inRefs) continue
      if (/^\S/.test(line)) break
      const m = line.match(/^\s+([A-Za-z0-9_]+):\s*(.*)$/)
      if (!m) continue
      refs[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
    }
    cache = { mtime, refs }
    return refs
  } catch {
    return cache.refs
  }
}

export function getKeys() {
  const refs = readRefs()
  const pick = name => String(process.env[name] || refs[name] || '').trim()
  const keys = {
    arkPlan: pick('AIHUB_ARK_PLAN_API_KEY'),
    deepseek: pick('AIHUB_DEEPSEEK_API_KEY'),
    minimax: pick('AIHUB_MINIMAX_API_KEY'),
    volcSpeech: pick('AIHUB_VOLC_SPEECH_API_KEY'),
  }
  return keys
}

export function keyStatus() {
  const keys = getKeys()
  return {
    arkPlan: Boolean(keys.arkPlan),
    deepseek: Boolean(keys.deepseek),
    minimax: Boolean(keys.minimax),
    volcSpeech: Boolean(keys.volcSpeech),
  }
}

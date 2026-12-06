// 记忆模块的适配层。模块没加载、断网、报错，都不影响对话。
// 只做三件事：取记忆行、把这一轮值得记的东西写回去、维护本地累积表。
import { planFactWrites, seedMergeIndex, detectMoment } from './memory-rules.js'

const MERGE_KEY = 'qiqi.memory.merge.v1'
const LAST_KEY = 'qiqi.memory.last.v1'
const MOMENT_KEY = 'qiqi.memory.moment.v1'
const MOMENT_WINDOW_MS = 10 * 60 * 1000
const MAX_LINES = 16
const LABEL = /^(你记得关于这个孩子的事|你们之前一起经历过)[:：]$/

export const memoryState = { available: false, online: true, lines: [] }

function api() {
  return typeof window === 'undefined' ? undefined : window.QiqiMemory
}

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {}
}

// promptLines() 会带「你记得关于这个孩子的事：」这种小标题和「- 」前缀，
// 服务端还会再包一层，所以这里先拍平成纯内容行。
export function flattenLines(lines) {
  const out = []
  for (const raw of Array.isArray(lines) ? lines : []) {
    const line = String(raw ?? '').trim()
    if (!line || LABEL.test(line)) continue
    const clean = line.replace(/^[-•]\s*/, '').trim()
    if (!clean || out.includes(clean)) continue
    out.push(clean)
    if (out.length >= MAX_LINES) break
  }
  return out
}

export async function loadLines() {
  const mod = api()
  if (!mod || typeof mod.promptLines !== 'function') {
    memoryState.available = false
    memoryState.lines = []
    return memoryState
  }
  memoryState.available = true
  try {
    const raw = await mod.promptLines()
    memoryState.online = raw.__online !== false
    memoryState.lines = flattenLines(raw)
    if (!Object.keys(read(MERGE_KEY, {})).length) {
      const seeded = seedMergeIndex(memoryState.lines)
      if (Object.keys(seeded).length) write(MERGE_KEY, seeded)
    }
  } catch {
    memoryState.online = false
  }
  return memoryState
}

// 一轮结束后调用；不阻塞 UI，失败也只是这次没写进去。
export async function observeTurn(userText) {
  const mod = api()
  const text = String(userText || '').trim()
  if (!mod || typeof mod.saveFact !== 'function' || !text) return { facts: 0, moments: 0 }

  const plan = planFactWrites(text, read(MERGE_KEY, {}), read(LAST_KEY, {}))
  let facts = 0
  for (const item of plan.writes) {
    try {
      if (await mod.saveFact({ factKey: item.key, content: item.content, importance: item.importance })) facts += 1
    } catch {}
  }
  write(MERGE_KEY, plan.merge)
  write(LAST_KEY, plan.last)

  let moments = 0
  const moment = detectMoment(text)
  if (moment) {
    const seen = read(MOMENT_KEY, {})
    if (Date.now() - (seen[moment] || 0) > MOMENT_WINDOW_MS) {
      seen[moment] = Date.now()
      write(MOMENT_KEY, seen)
      try {
        if (await mod.saveMoment(moment)) moments += 1
      } catch {}
    }
  }

  if (facts || moments) await loadLines()
  return { facts, moments }
}

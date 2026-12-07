// 记忆适配层：只跟本机的 /api/memory 打交道，数据存在 data/local_db.json。
// 写失败不影响对话；下一轮重说一遍就会再写一次。
import { planFactWrites, seedMergeIndex, detectMoment } from './memory-rules.js'

// 索引键带版本：换存储后端时升一版，旧索引作废，避免误判成「已写过」而跳过写入。
const MERGE_KEY = 'qiqi.memory.merge.v2'
const LAST_KEY = 'qiqi.memory.last.v2'
const MOMENT_KEY = 'qiqi.memory.moment.v2'
const MOMENT_WINDOW_MS = 10 * 60 * 1000

export const memoryState = { online: true, count: 0 }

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

async function request(path, init) {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.json()
}

// 只刷新状态（条数 / 可达性）；system prompt 由服务端自己读文件拼，不经过浏览器。
export async function loadLines() {
  try {
    const data = await request('/api/memory')
    memoryState.online = true
    memoryState.count = Number(data.count) || 0
    if (!Object.keys(read(MERGE_KEY, {})).length) {
      const seeded = seedMergeIndex((data.facts || []).map((row) => row.content))
      if (Object.keys(seeded).length) write(MERGE_KEY, seeded)
    }
  } catch {
    memoryState.online = false
  }
  return memoryState
}

// 一轮结束后调用；不阻塞 UI。
export async function observeTurn(userText) {
  const text = String(userText || '').trim()
  if (!text) return { facts: 0, moments: 0 }

  const baseLast = read(LAST_KEY, {})
  const plan = planFactWrites(text, read(MERGE_KEY, {}), baseLast)
  const saved = {}
  let facts = 0
  for (const item of plan.writes) {
    try {
      const res = await request('/api/memory', {
        method: 'POST',
        body: JSON.stringify({ kind: 'fact', factKey: item.key, content: item.content, importance: item.importance }),
      })
      if (res.ok) {
        facts += 1
        saved[item.key] = item.content
      }
    } catch {}
  }
  write(MERGE_KEY, plan.merge)
  // 只有真的写成功才记「已写过」；失败的下轮还要再试
  write(LAST_KEY, { ...baseLast, ...saved })

  let moments = 0
  const moment = detectMoment(text)
  if (moment) {
    const seen = read(MOMENT_KEY, {})
    if (Date.now() - (seen[moment] || 0) > MOMENT_WINDOW_MS) {
      seen[moment] = Date.now()
      write(MOMENT_KEY, seen)
      try {
        const res = await request('/api/memory', {
          method: 'POST',
          body: JSON.stringify({ kind: 'moment', content: moment }),
        })
        if (res.ok) moments += 1
      } catch {}
    }
  }

  if (facts || moments) await loadLines()
  return { facts, moments }
}

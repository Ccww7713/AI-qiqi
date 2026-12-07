// 记忆的本地存储：一个 JSON 文件，读写都在这里。
// 单进程、同步读写、写时先写 .tmp 再改名，避免写一半崩了把文件弄坏。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ROOT } from './config.js'

export const DB_FILE = join(ROOT, 'data', 'local_db.json')
const MAX_FACTS = 50
const MAX_MOMENTS = 50
const MAX_CONTENT = 120

const empty = () => ({ version: 1, updatedAt: '', facts: [], moments: [] })

export function createMemoryStore(file = DB_FILE) {
  function read() {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      return {
        version: 1,
        updatedAt: String(data.updatedAt || ''),
        facts: Array.isArray(data.facts) ? data.facts.filter((row) => row && row.factKey && row.content) : [],
        moments: Array.isArray(data.moments) ? data.moments.filter((row) => row && row.content) : [],
      }
    } catch {
      return empty()
    }
  }

  function write(data) {
    mkdirSync(dirname(file), { recursive: true })
    const next = { ...data, version: 1, updatedAt: new Date().toISOString() }
    const tmp = file + '.tmp'
    writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
    renameSync(tmp, file)
    return next
  }

  return {
    file,
    read,
    list() {
      return read()
    },
    // 给 system prompt 用的纯内容行：重要的事实在前，最近的事件在后。
    promptLines(limitFacts = 12, limitMoments = 5) {
      const { facts, moments } = read()
      const top = facts
        .slice()
        .sort((a, b) => (Number(b.importance) || 0) - (Number(a.importance) || 0) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, limitFacts)
        .map((row) => row.content)
      const recent = moments.slice(0, limitMoments).map((row) => row.content)
      return [...top, ...recent]
    },
    saveFact({ factKey, content, importance = 0.5 } = {}) {
      const key = String(factKey || '').trim().slice(0, 60)
      const text = String(content || '').trim().slice(0, MAX_CONTENT)
      if (!key || !text) return false
      const data = read()
      const row = {
        factKey: key,
        content: text,
        importance: Math.min(1, Math.max(0, Number(importance) || 0.5)),
        updatedAt: new Date().toISOString(),
      }
      const index = data.facts.findIndex((item) => item.factKey === key)
      if (index >= 0) data.facts[index] = row
      else data.facts.push(row)
      data.facts = data.facts.slice(-MAX_FACTS)
      write(data)
      return true
    },
    saveMoment(content) {
      const text = String(content || '').trim().slice(0, MAX_CONTENT)
      if (!text) return false
      const data = read()
      data.moments.unshift({ content: text, happenedAt: new Date().toISOString() })
      data.moments = data.moments.slice(0, MAX_MOMENTS)
      write(data)
      return true
    },
    forget(factKey) {
      const key = String(factKey || '').trim()
      if (!key) return false
      const data = read()
      const next = data.facts.filter((item) => item.factKey !== key)
      if (next.length === data.facts.length) return false
      data.facts = next
      write(data)
      return true
    },
    clear() {
      write(empty())
      return true
    },
  }
}

export const memoryStore = createMemoryStore()

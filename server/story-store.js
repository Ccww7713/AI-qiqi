// 故事进度：一个 JSON 文件，读写都在这里。
// 和 memory-store 一样：同步读写、先写 .tmp 再 rename、坏文件按空库读。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DATA_DIR } from './config.js'

export const STORY_FILE = join(DATA_DIR, 'stories.json')

const empty = () => ({ version: 1, updatedAt: '', current: '', series: {}, pending: null, awaitingName: false, personalName: '', restarts: 0, paused: false })

export function createStoryStore(file = STORY_FILE) {
  function read() {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      return {
        version: 1,
        updatedAt: String(data.updatedAt || ''),
        current: String(data.current || ''),
        series: data.series && typeof data.series === 'object' ? data.series : {},
        pending: data.pending && data.pending.ask ? data.pending : null,
        awaitingName: Boolean(data.awaitingName),
        personalName: String(data.personalName || ''),
        restarts: Number(data.restarts) || 0,
        paused: Boolean(data.paused),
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

  const patch = (id, changes) => {
    const data = read()
    data.series[id] = { chapter: 0, beat: 0, done: false, choices: [], ...(data.series[id] || {}), ...changes, updatedAt: new Date().toISOString() }
    write(data)
    return data.series[id]
  }

  return {
    file,
    read,
    progress(id) {
      const data = read()
      return data.series[id] || { chapter: 0, beat: 0, done: false, choices: [] }
    },
    setProgress: patch,
    setCurrent(id) {
      const data = read()
      data.current = String(id || '')
      write(data)
    },
    pending() {
      return read().pending
    },
    setPending(pending) {
      const data = read()
      data.pending = pending || null
      write(data)
    },
    clearPending() {
      const data = read()
      data.pending = null
      write(data)
    },
    awaitingName() {
      return read().awaitingName
    },
    setAwaitingName(value) {
      const data = read()
      data.awaitingName = Boolean(value)
      write(data)
    },
    personalName() {
      return read().personalName
    },
    restarts() {
      return read().restarts
    },
    paused() {
      return read().paused
    },
    setPaused(value) {
      const data = read()
      data.paused = Boolean(value)
      write(data)
    },
    setRestarts(value) {
      const data = read()
      data.restarts = Math.max(0, Number(value) || 0)
      write(data)
    },
    setPersonalName(name) {
      const data = read()
      data.personalName = String(name || '')
      write(data)
    },
    reset(id) {
      const data = read()
      delete data.series[id]
      data.pending = null
      write(data)
    },
    clearAll() {
      write(empty())
    },
  }
}

export const storyStore = createStoryStore()

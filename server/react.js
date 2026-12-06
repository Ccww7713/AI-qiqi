export const TAGS = ['[Thought]', '[Action]', '[Final Answer]']

export function findEarliestTag(text) {
  let best = null
  for (const tag of TAGS) {
    const index = text.indexOf(tag)
    if (index < 0) continue
    if (!best || index < best.index) best = { tag, index }
  }
  return best
}

function balancedJson(text, start) {
  let depth = 0, inString = false, escape = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

export function parseAction(text) {
  const brace = text.indexOf('{')
  if (brace < 0) return { error: 'no-json', raw: text.trim().slice(0, 300) }
  const jsonText = balancedJson(text, brace)
  if (!jsonText) return { error: 'incomplete-json', raw: text.trim().slice(0, 300) }
  const before = text.slice(0, brace).trim()
  const name = (before.match(/^([A-Za-z_][A-Za-z0-9_]*)/) || [])[1] || ''
  let args = {}
  try {
    args = JSON.parse(jsonText)
  } catch {
    return { error: 'bad-json', name, raw: text.trim().slice(0, 300) }
  }
  return { name, args, raw: text.slice(0, brace + jsonText.length).trim() }
}

export class ReactParser {
  constructor() {
    this.buffer = ''
    this.mode = 'idle'
    this.sawTag = false
    this.finalStarted = false
    this.actionDone = false
    this.plainBuffer = ''
  }

  push(chunk) {
    const events = []
    this.buffer += chunk
    this.#drain(events)
    return events
  }

  #drain(events) {
    let guard = 0
    while (guard++ < 50) {
      if (this.mode === 'action-done') return
      if (this.mode === 'final') {
        if (this.buffer) {
          events.push({ type: 'delta', text: this.buffer })
          this.buffer = ''
        }
        return
      }
      if (this.mode === 'idle') {
        const hit = findEarliestTag(this.buffer)
        if (!hit) {
          if (!this.sawTag && this.buffer.length > 120) {
            events.push({ type: 'delta', text: this.buffer })
            this.buffer = ''
            this.finalStarted = true
          }
          return
        }
        if (hit.index > 0) {
          const before = this.buffer.slice(0, hit.index)
          if (before.trim()) {
            if (!this.sawTag) events.push({ type: 'delta', text: before })
          }
        }
        this.sawTag = true
        this.buffer = this.buffer.slice(hit.index + hit.tag.length)
        if (hit.tag === '[Thought]') this.mode = 'thought'
        else if (hit.tag === '[Action]') this.mode = 'action'
        else { this.mode = 'final'; this.finalStarted = true }
        if (this.mode === 'final' && this.buffer) {
          events.push({ type: 'delta', text: this.buffer })
          this.buffer = ''
        }
        continue
      }
      if (this.mode === 'thought') {
        const hit = findEarliestTag(this.buffer)
        if (!hit) return
        const thought = this.buffer.slice(0, hit.index).trim()
        if (thought) events.push({ type: 'thought', text: thought })
        this.buffer = this.buffer.slice(hit.index + hit.tag.length)
        if (hit.tag === '[Action]') this.mode = 'action'
        else if (hit.tag === '[Final Answer]') {
          this.mode = 'final'
          this.finalStarted = true
          if (this.buffer) { events.push({ type: 'delta', text: this.buffer }); this.buffer = '' }
        } else this.mode = 'thought'
        continue
      }
      if (this.mode === 'action') {
        const action = parseAction(this.buffer)
        if (action.error === 'incomplete-json' || action.error === 'no-json') return
        events.push({ type: 'action', ...action })
        this.actionDone = true
        this.mode = 'action-done'
        return
      }
    }
  }

  finish() {
    const events = []
    if (this.mode === 'thought' && this.buffer.trim()) events.push({ type: 'thought', text: this.buffer.trim() })
    else if (this.mode === 'action' && this.buffer.trim()) {
      const action = parseAction(this.buffer)
      events.push({ type: 'action', ...action })
    } else if (this.buffer && (this.mode === 'final' || !this.sawTag)) {
      events.push({ type: 'delta', text: this.buffer })
    }
    this.buffer = ''
    return events
  }
}

export class SentenceEmitter {
  constructor(onSentence, { max = 60 } = {}) {
    this.onSentence = onSentence
    this.buffer = ''
    this.max = max
  }

  push(text) {
    this.buffer += text
    this.#drain()
  }

  #drain() {
    let guard = 0
    while (guard++ < 20) {
      const match = this.buffer.match(/^[\s\S]*?[。！？!?；;\n]/)
      if (!match) break
      const sentence = match[0].trim()
      this.buffer = this.buffer.slice(match[0].length)
      if (sentence) this.onSentence(sentence)
    }
    if (this.buffer.length > this.max) {
      const soft = this.buffer.slice(0, this.max)
      const cut = Math.max(soft.lastIndexOf('，'), soft.lastIndexOf('、'), soft.lastIndexOf(','))
      if (cut > 8) {
        const sentence = this.buffer.slice(0, cut + 1).trim()
        this.buffer = this.buffer.slice(cut + 1)
        if (sentence) this.onSentence(sentence)
      }
    }
  }

  flush() {
    const rest = this.buffer.trim()
    this.buffer = ''
    if (rest) this.onSentence(rest)
  }
}

export function splitSentences(text) {
  const out = []
  let rest = String(text || '')
  while (rest.length) {
    const match = rest.match(/^[\s\S]*?[。！？!?；;\n]/)
    if (!match) break
    const sentence = match[0].trim()
    rest = rest.slice(match[0].length)
    if (sentence) out.push(sentence)
  }
  if (rest.trim()) out.push(rest.trim())
  return out
}

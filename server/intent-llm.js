// 模型兜底：词表没把握时问一次大模型。
// 分工固定——模型只负责"听懂这句话是什么意思"，判定与执行仍归状态机/导演。
import { streamChat } from './llm.js'

const SYSTEM = '你是儿童语音助手的意图分类器。只输出一行 JSON，不要解释、不要 markdown。'

export function extractJson(raw) {
  const match = String(raw || '').match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    return JSON.parse(match[0])
  } catch {
    return null
  }
}

export function parseModelIntent(raw) {
  const data = extractJson(raw)
  if (!data) return null
  const kind = String(data.intent || '').toLowerCase()
  const allowed = ['guess', 'song', 'story', 'draw', 'riddle', 'question', 'chat', 'stop', 'safety']
  if (!allowed.includes(kind)) return null
  return {
    kind,
    guess: String(data.guess || '').slice(0, 20),
    confidence: Number(data.confidence) || 0.5,
  }
}

// 故事答题：把孩子的自由说法映射到已有的选项上；映射不到就返回 null，交给状态机再问一次。
export function parseStoryOption(raw, labels = []) {
  const data = extractJson(raw)
  if (!data) return null
  const option = String(data.option || '').trim()
  if (!labels.includes(option)) return null
  return { option }
}

// 改画：把"把恐龙画成红色"翻译成一版完整提示词（保留主体与构图）。
export function parseImageEdit(raw) {
  const data = extractJson(raw)
  if (!data) return null
  const prompt = String(data.prompt || '').trim().slice(0, 200)
  return prompt.length >= 2 ? { prompt } : null
}

async function askJson(user, { timeoutMs = 1500, signal, maxTokens = 120 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('intent timeout')), timeoutMs)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let raw = ''
  try {
    for await (const delta of streamChat(
      [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
      { signal: combined, maxTokens, temperature: 0 },
    )) {
      raw += delta
    }
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
  return raw
}

export async function classifyIntentWithModel(text, { pendingRiddle = false, timeoutMs = 1500, signal } = {}) {
  const user = [
    '孩子在和奇奇说话。' + (pendingRiddle ? '奇奇刚出了一个谜语，正等孩子猜。' : ''),
    '孩子说："' + String(text).slice(0, 80) + '"',
    '从下面选一个意图：',
    '- guess：孩子在猜谜底',
    '- song：想听歌、点歌',
    '- story：想听故事',
    '- draw：想画画',
    '- riddle：想猜谜语',
    '- question：在问问题',
    '- chat：其他聊天',
    '只输出：{"intent":"...","guess":"孩子猜的答案，不是猜谜就空字符串","confidence":0到1}',
  ].join('\n')
  return parseModelIntent(await askJson(user, { timeoutMs, signal, maxTokens: 80 }))
}

export async function resolveStoryOption(text, ask, { timeoutMs = 1500, signal } = {}) {
  const labels = (ask?.options || []).map(o => (typeof o === 'string' ? o : o.label)).filter(Boolean)
  if (labels.length < 2) return null
  const user = [
    '奇奇问孩子："' + String(ask.q || '').slice(0, 80) + '"',
    '可选答案：' + labels.join(' / '),
    '孩子回答："' + String(text).slice(0, 40) + '"',
    '判断孩子说的是哪个答案（允许意译、只说一半）。不是就输出空字符串。',
    '只输出：{"option":"选项原文或空"}',
  ].join('\n')
  return parseStoryOption(await askJson(user, { timeoutMs, signal, maxTokens: 60 }), labels)
}

export async function resolveImageEdit(instruction, basePrompt, { timeoutMs = 2500, signal } = {}) {
  const user = [
    '奇奇刚给孩子画了一张画，原始提示词是："' + String(basePrompt).slice(0, 200) + '"',
    '孩子现在说："' + String(instruction).slice(0, 60) + '"',
    '把这句话理解成"在原画基础上改什么"，重写一版完整提示词：',
    '- 保留原来的主体、构图、场景，只改孩子要求的部分；',
    '- 不要加孩子没说的东西；',
    '- 不超过 80 个字。',
    '只输出：{"prompt":"新的提示词"}',
  ].join('\n')
  return parseImageEdit(await askJson(user, { timeoutMs, signal, maxTokens: 140 }))
}

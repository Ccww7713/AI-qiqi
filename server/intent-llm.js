// 模型兜底意图：词表没把握、而且当前有"待答谜语"时，才问一次大模型。
// 大模型只回答"这句话是什么意图"，不负责判定对错——判定仍归状态机。
import { streamChat } from './llm.js'

const SYSTEM = '你是儿童语音助手的意图分类器。只输出一行 JSON，不要解释、不要 markdown。'

export function parseModelIntent(raw) {
  const match = String(raw || '').match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const data = JSON.parse(match[0])
    const kind = String(data.intent || '').toLowerCase()
    const allowed = ['guess', 'song', 'story', 'draw', 'riddle', 'question', 'chat', 'stop', 'safety']
    if (!allowed.includes(kind)) return null
    return {
      kind,
      guess: String(data.guess || '').slice(0, 20),
      confidence: Number(data.confidence) || 0.5,
    }
  } catch {
    return null
  }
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

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('intent timeout')), timeoutMs)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let raw = ''
  try {
    for await (const delta of streamChat(
      [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
      { signal: combined, maxTokens: 80, temperature: 0 },
    )) {
      raw += delta
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  return parseModelIntent(raw)
}

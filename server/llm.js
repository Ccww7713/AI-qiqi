import { config } from './config.js'
import { getKeys } from './credentials.js'

let supportsThinkingField = true

function endpoint() {
  return config.arkPlanBase.replace(/\/+$/, '') + '/chat/completions'
}

async function openStream(messages, { maxTokens, temperature, signal, thinking, model }) {
  const key = getKeys().arkPlan
  if (!key) throw new Error('没有配置 Ark plan Key（AIHUB_ARK_PLAN_API_KEY）')
  const body = {
    model: model || config.textModel,
    messages,
    stream: true,
    max_tokens: maxTokens || 800,
    temperature: temperature ?? 0.8,
  }
  if (!thinking && supportsThinkingField) body.thinking = { type: 'disabled' }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('大模型响应超时')), 45000)
  const onAbort = () => ctrl.abort(signal?.reason || new Error('已取消'))
  if (signal?.aborted) ctrl.abort(signal.reason || new Error('已取消'))
  else signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(endpoint(), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const err = new Error('LLM HTTP ' + res.status + ' ' + text.slice(0, 300))
      err.status = res.status
      err.body = text
      throw err
    }
    return { res, cleanup: () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) } }
  } catch (error) {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    throw error
  }
}

export async function* streamChat(messages, options = {}) {
  const thinking = options.thinking === true
  let opened
  try {
    opened = await openStream(messages, { ...options, thinking })
  } catch (error) {
    const retryWithoutThinking = !thinking && supportsThinkingField
      && (error.status === 400 || error.status === 422)
      && /thinking|reason/i.test(String(error.body || error.message))
    if (!retryWithoutThinking) throw error
    supportsThinkingField = false
    opened = await openStream(messages, { ...options, thinking: true })
  }
  const reader = opened.res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === '[DONE]') continue
        let json
        try { json = JSON.parse(data) } catch { continue }
        const delta = json?.choices?.[0]?.delta
        if (!delta) continue
        const content = delta.content
        if (typeof content === 'string' && content) yield content
        else if (Array.isArray(content)) {
          for (const part of content) if (part?.type === 'text' && part.text) yield part.text
        }
      }
    }
  } finally {
    try { await reader.cancel() } catch {}
    opened.cleanup()
  }
}

export async function completeOnce(messages, options = {}) {
  let text = ''
  for await (const delta of streamChat(messages, options)) text += delta
  return text
}

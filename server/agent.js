import { config } from './config.js'
import { log, logError } from './log.js'
import { streamChat } from './llm.js'
import { ReactParser, SentenceEmitter, splitSentences } from './react.js'
import { buildSystemPrompt, buildFastPrompt, userPayload } from './prompts.js'
import { guardInput, filterOutput, ensureFastMarker, cleanForSpeech } from './safety.js'
import { addMessage, rateLimit, checkRest } from './sessions.js'
import { executeTool, compactResult, illustrate } from './tools.js'
import { storyPromptHint, planStoryTurn } from './story.js'

const REPEAT_RE = /^(再|重新)(讲|说)(一遍|一次)|再说一遍|再讲一遍|重复一下|再说一次/
const GREETING_RE = /^(你好|嗨|哈喽|嗨喽|早上好|中午好|下午好|晚上好|奇奇你好|你好呀)/
const THANKS_RE = /谢谢|谢谢你|感谢/
const BYE_RE = /再见|拜拜|晚安|下次见/
const EMOTION_RE = /我害怕|我累了|我好累|我难过|我不开心|我开心|我生气了|我孤单|我想哭/
const NO_TOOL_RE = /不要(画|画画|图片|唱歌|音乐)|别(画|唱|放歌)|不想听歌|不想看图片/
const TOOL_RE = /画|长什么样|长啥样|给我看|动画|视频|会动的|唱歌|唱首|放首歌|音乐|今天|现在|最新|新闻|天气|气温|比赛|车|屏幕|摄像头|定位/

function toolIntent(text) {
  return TOOL_RE.test(String(text || ''))
}

export function classifyFast(text) {
  const value = String(text || '').trim()
  if (!value) return false
  if (REPEAT_RE.test(value)) return true
  if (NO_TOOL_RE.test(value)) return true
  if (GREETING_RE.test(value) && !toolIntent(value.replace(GREETING_RE, ''))) return true
  if (THANKS_RE.test(value) && !toolIntent(value.replace(THANKS_RE, ''))) return true
  if (BYE_RE.test(value) && !toolIntent(value.replace(BYE_RE, ''))) return true
  if (EMOTION_RE.test(value) && !toolIntent(value.replace(EMOTION_RE, ''))) return true
  return false
}

function cannedFast(text) {
  if (REPEAT_RE.test(text)) return '好呀，奇奇再说一遍。'
  if (BYE_RE.test(text)) return '再见啦，奇奇等你回来。'
  if (THANKS_RE.test(text)) return '不客气呀，奇奇最喜欢和你玩了。'
  if (EMOTION_RE.test(text)) return '奇奇在这里陪你。要不要抱抱奇奇？'
  return '你好呀，我是奇奇！你想听故事，还是猜个谜语？'
}

function send(sendFn, obj) {
  try { sendFn(obj) } catch {}
}

function speak(sendFn, text) {
  const clean = cleanForSpeech(text)
  if (clean) send(sendFn, { type: 'speak', text: clean })
}

function speakSentences(sendFn, text) {
  for (const sentence of splitSentences(cleanForSpeech(text))) speak(sendFn, sentence)
}

function assistantMessage(sendFn, text, { fastPath = false, provider = '' } = {}) {
  send(sendFn, { type: 'assistant_delta', text })
  send(sendFn, { type: 'assistant_done', text, fastPath, provider })
  if (fastPath) speakSentences(sendFn, text)
  else speakSentences(sendFn, text)
}

function updateLast(session, userText, finalText) {
  addMessage(session, 'user', userText)
  addMessage(session, 'assistant', finalText)
  session.lastFinal = finalText
  session.lastFinalAt = Date.now()
}

async function runStoryTurn(session, text, sendFn, result) {
  send(sendFn, { type: 'user_ack', displayText: text })
  send(sendFn, { type: 'state', phase: 'speaking' })
  if (result.image) {
    send(sendFn, { type: 'media', kind: 'image', url: result.image, caption: result.series || '', provider: 'local' })
  }
  const ask = result.ask || null
  const speech = String(result.say || result.text || '')
  send(sendFn, { type: 'assistant_delta', text: speech })
  const filtered = filterOutput(speech)
  send(sendFn, { type: 'assistant_done', text: filtered, fastPath: false, story: true })
  if (ask) send(sendFn, { type: 'story_choice', question: ask.q, options: ask.options })
  speakSentences(sendFn, filtered)
  updateLast(session, text, filtered)
  send(sendFn, { type: 'done' })
  // 章节开头：后台补一张插图，画完再挂到这一轮（不挡说话）。
  if (result.chapterStart && result.scene) {
    const scene = result.scene
    setTimeout(() => {
      illustrate(scene, { session, send: sendFn }).catch(() => {})
    }, 1500)
  }
}

async function runFast(session, text, sendFn, signal, memory = []) {
  send(sendFn, { type: 'state', phase: 'thinking' })
  const messages = [
    { role: 'system', content: buildFastPrompt(session.ageBand, memory) },
    ...session.messages.slice(-6),
    { role: 'user', content: userPayload(session, text, storyPromptHint(text)) },
  ]
  let full = ''
  let first = true
  try {
    for await (const delta of streamChat(messages, { signal, maxTokens: 180, temperature: 0.9 })) {
      if (first) { first = false; send(sendFn, { type: 'state', phase: 'speaking' }) }
      full += delta
      send(sendFn, { type: 'assistant_delta', text: delta })
    }
  } catch (error) {
    if (signal?.aborted) return
    logError('fast_llm_failed', error)
    full = cannedFast(text)
  }
  if (!full.trim()) full = cannedFast(text)
  const filtered = ensureFastMarker(filterOutput(full, { fastPath: true }))
  send(sendFn, { type: 'assistant_done', text: filtered, fastPath: true })
  speakSentences(sendFn, filtered)
  updateLast(session, text, filtered)
  send(sendFn, { type: 'done' })
}

async function runReact(session, text, sendFn, signal, memory = []) {
  send(sendFn, { type: 'state', phase: 'thinking' })
  const messages = [
    { role: 'system', content: buildSystemPrompt(session.ageBand, memory) },
    ...session.messages.slice(-12),
    { role: 'user', content: userPayload(session, text, storyPromptHint(text)) },
  ]
  let finalText = ''
  let finalFiltered = ''
  let rounds = 0
  let sawAny = false
  let storyAsk = null
  const emitter = new SentenceEmitter((sentence) => {
    const safe = filterOutput(sentence)
    speak(sendFn, safe)
  })

  try {
    while (rounds < 3) {
      const parser = new ReactParser()
      const streamAbort = new AbortController()
      const combined = AbortSignal.any([signal, streamAbort.signal].filter(Boolean))
      let action = null
      let raw = ''
      let sawFinal = false
      try {
        for await (const delta of streamChat(messages, { signal: combined, maxTokens: 700, temperature: 0.85 })) {
          raw += delta
          for (const event of parser.push(delta)) {
            if (event.type === 'thought') {
              sawAny = true
              send(sendFn, { type: 'react', phase: 'thought', text: String(event.text || '').slice(0, 40) })
            } else if (event.type === 'action') {
              sawAny = true
              action = event
              send(sendFn, { type: 'react', phase: 'action', tool: event.name, args: event.args || {}, raw: event.raw || '' })
              streamAbort.abort(new Error('action-ready'))
              break
            } else if (event.type === 'delta') {
              sawAny = true
              sawFinal = true
              finalText += event.text
              send(sendFn, { type: 'assistant_delta', text: event.text })
              emitter.push(event.text)
            }
          }
          if (action) break
        }
      } catch (error) {
        if (streamAbort.signal.aborted && action) {
          // action already parsed; ignore the abort
        } else if (signal?.aborted) return
        else {
          logError('react_llm_failed', error, { round: rounds })
          if (!sawAny) throw error
        }
      }
      for (const event of parser.finish()) {
        if (event.type === 'thought') send(sendFn, { type: 'react', phase: 'thought', text: String(event.text || '').slice(0, 40) })
        else if (event.type === 'action' && !action) {
          action = event
          send(sendFn, { type: 'react', phase: 'action', tool: event.name, args: event.args || {}, raw: event.raw || '' })
        } else if (event.type === 'delta' && !event.text.startsWith('[Action]')) {
          finalText += event.text
          send(sendFn, { type: 'assistant_delta', text: event.text })
          emitter.push(event.text)
        }
      }
      if (!action) break
      rounds += 1
      messages.push({ role: 'assistant', content: raw.trim().slice(0, 2000) || ('[Action] ' + action.name) })
      if (action.error) {
        const observation = { ok: false, error: action.error, message: 'Action 参数格式不正确，请用合法 JSON 重试一次。' }
        send(sendFn, { type: 'react', phase: 'observation', tool: action.name || 'unknown', ok: false, summary: observation.message, data: observation })
        messages.push({ role: 'user', content: '[Observation] ' + JSON.stringify(observation) + '\n请继续：最多一个 Action，或给出 Final Answer。' })
        continue
      }
      send(sendFn, { type: 'state', phase: 'tool' })
      let result
      try {
        result = await executeTool(action.name, action.args, {
          keys: (await import('./credentials.js')).getKeys(),
          session,
          turnText: text,
          send: sendFn,
          videoSend: session.sendRaw || sendFn,
          signal,
        })
      } catch (error) {
        logError('tool_failed', error, { tool: action.name })
        result = { ok: false, provider: 'none', degraded: true, message: '工具执行失败，请用友好话术告诉孩子。' }
      }
      const summary = result?.simulated ? '当前设备未接入，已如实说明'
        : result?.degraded ? '主通道不可用，已使用备用方式'
        : result?.ok ? '成功' : (result?.message || '没有完成')
      send(sendFn, {
        type: 'react', phase: 'observation', tool: action.name,
        ok: Boolean(result?.ok), provider: result?.provider || '', degraded: Boolean(result?.degraded), simulated: Boolean(result?.simulated),
        summary, data: compactResult(result),
      })
      if (result?.url && action.name === 'draw_image') {
        send(sendFn, { type: 'media', kind: 'image', url: result.url, caption: result.caption || '', provider: result.provider, degraded: Boolean(result.degraded) })
      }
      if (result?.track && action.name === 'play_music') {
        send(sendFn, { type: 'media', kind: 'music', track: result.track, provider: result.provider, degraded: Boolean(result.degraded) })
      }
      if (result?.animation && action.name === 'make_video') {
        send(sendFn, { type: 'video_failed', provider: result.provider, message: result.message || '动画迷路了', fallback: 'mascot-dance' })
      }
      if (action.name === 'tell_story') {
        if (result?.image) {
          send(sendFn, { type: 'media', kind: 'image', url: result.image, caption: result.series || '', provider: 'local' })
        }
        storyAsk = result?.ask || null
      }
      messages.push({ role: 'user', content: '[Observation] ' + JSON.stringify(compactResult(result)) + '\n请继续：最多一个 Action，或给出 Final Answer。' })
    }

    if (!finalText.trim()) {
      messages.push({ role: 'user', content: '现在请直接用 [Final Answer] 回答孩子，不要再调用工具。' })
      const parser = new ReactParser()
      let raw = ''
      try {
        for await (const delta of streamChat(messages, { signal, maxTokens: 400, temperature: 0.85 })) {
          raw += delta
          for (const event of parser.push(delta)) {
            if (event.type === 'delta') {
              finalText += event.text
              send(sendFn, { type: 'assistant_delta', text: event.text })
              emitter.push(event.text)
            } else if (event.type === 'thought') {
              send(sendFn, { type: 'react', phase: 'thought', text: String(event.text || '').slice(0, 40) })
            }
          }
        }
        for (const event of parser.finish()) {
          if (event.type === 'delta') {
            finalText += event.text
            send(sendFn, { type: 'assistant_delta', text: event.text })
            emitter.push(event.text)
          }
        }
      } catch (error) {
        if (!signal?.aborted) logError('final_retry_failed', error)
      }
    }
  } catch (error) {
    if (signal?.aborted) return
    logError('react_failed', error)
    finalText = '奇奇刚才绕晕了，我们再说一次好不好？'
    send(sendFn, { type: 'assistant_delta', text: finalText })
    emitter.push(finalText)
  }

  emitter.flush()
  finalFiltered = filterOutput(finalText.trim())
  if (!finalFiltered) finalFiltered = '奇奇在这里呀，你想聊点什么？'
  send(sendFn, { type: 'assistant_done', text: finalFiltered, fastPath: false })
  if (storyAsk) send(sendFn, { type: 'story_choice', question: storyAsk.q, options: storyAsk.options })
  updateLast(session, text, finalFiltered)
  send(sendFn, { type: 'done' })
}

export async function runTurn(session, rawText, sendFn, signal, memory = []) {
  const text = String(rawText || '').trim().slice(0, 300)
  if (!text) return
  session.turnCount += 1
  session.currentText = text
  const rest = checkRest(session)
  session.lastUserAt = Date.now()

  const guard = guardInput(text)
  if (guard) {
    const display = guard.safeText
    send(sendFn, { type: 'user_ack', displayText: display, redacted: guard.kind === 'pii' })
    if (guard.kind === 'self_harm') {
      log('safety_self_harm', {})
      try {
        await executeTool('contact_parent', { reason: 'self_harm' }, { keys: {}, session, turnText: text, send: sendFn, signal })
      } catch {}
    }
    send(sendFn, { type: 'safety', kind: guard.kind, text: guard.reply })
    assistantMessage(sendFn, guard.reply, { fastPath: guard.kind === 'identity' })
    addMessage(session, 'user', guard.kind === 'pii' ? '[已隐藏]' : display)
    addMessage(session, 'assistant', guard.reply)
    session.lastFinal = guard.reply
    session.lastFinalAt = Date.now()
    send(sendFn, { type: 'done' })
    return
  }

  if (rest.resting) {
    const phrase = '奇奇眼睛有点累啦，我们休息一下好不好？你可以去喝口水或者看看窗外'
    send(sendFn, { type: 'rest', until: rest.until })
    send(sendFn, { type: 'assistant_delta', text: phrase })
    send(sendFn, { type: 'assistant_done', text: phrase, fastPath: false })
    speak(sendFn, phrase)
    send(sendFn, { type: 'done' })
    return
  }

  if (!rateLimit(session, 'turns', config.maxTurnsPer10Min)) {
    const msg = '奇奇需要休息一下，我们等会儿再聊好不好？（快速响应）'
    assistantMessage(sendFn, msg, { fastPath: true })
    return
  }

  if (REPEAT_RE.test(text) && session.lastFinal) {
    const replay = ensureFastMarker(session.lastFinal)
    send(sendFn, { type: 'assistant_delta', text: replay })
    send(sendFn, { type: 'assistant_done', text: replay, fastPath: true })
    speakSentences(sendFn, replay)
    addMessage(session, 'user', text)
    addMessage(session, 'assistant', replay)
    session.lastFinal = replay
    session.lastFinalAt = Date.now()
    send(sendFn, { type: 'done' })
    return
  }

  // 故事轮：确定性出正文，不让模型即兴编（实测第二段会被编跑）。
  const storyTurn = planStoryTurn(text)
  if (storyTurn && storyTurn.ok) {
    await runStoryTurn(session, text, sendFn, storyTurn)
    return
  }

  if (classifyFast(text)) {
    send(sendFn, { type: 'user_ack', displayText: text })
    try {
      await runFast(session, text, sendFn, signal, memory)
    } catch (error) {
      if (!signal?.aborted) {
        logError('fast_turn_failed', error)
        const msg = ensureFastMarker(cannedFast(text))
        assistantMessage(sendFn, msg, { fastPath: true })
        updateLast(session, text, msg)
        send(sendFn, { type: 'done' })
      }
    }
    return
  }

  send(sendFn, { type: 'user_ack', displayText: text })
  await runReact(session, text, sendFn, signal, memory)
}

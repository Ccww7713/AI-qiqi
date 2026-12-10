import { config } from './config.js'
import { log, logError } from './log.js'
import { streamChat } from './llm.js'
import { ReactParser, SentenceEmitter, splitSentences } from './react.js'
import { buildSystemPrompt, buildFastPrompt, userPayload } from './prompts.js'
import { guardInput, filterOutput, ensureFastMarker, cleanForSpeech } from './safety.js'
import { addMessage, rateLimit, checkRest } from './sessions.js'
import { executeTool, compactResult, illustrate } from './tools.js'
import { storyPromptHint, planStoryTurn, matchChoice } from './story.js'
import { storyStore } from './story-store.js'
import { classifyIntent, looksLikeGuess } from './intent.js'
import { classifyIntentWithModel, resolveStoryOption, resolveImageEdit } from './intent-llm.js'
import { decide } from './director.js'
import { createTrip, directorTrip, ensureProgram, imagesLeft } from './trip.js'

import { classifyFast, stripWakePhrase, REPEAT_RE } from './fast-path.js'
export { classifyFast }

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
  const cleaned = filterOutput(full) || filterOutput(cannedFast(text))
  const filtered = ensureFastMarker(cleaned)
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


// ── 导演模式（v2）────────────────────────────────────────────
// 导演只决定"这一段演什么"；故事仍由 story.js 的确定性引擎出正文，
// 聊天/画画/放歌仍交回原有 ReAct 管线，避免重写已验证的链路。

const RIDDLE_REPLY = {
  correct: (v) => '猜对啦，就是' + v.answer + '！',
  wrong: (v) => '不是这个哦。' + (v.hint || '再想想？'),
  hint: (v) => v.hint || '再想想看？',
  reveal: (v) => '答案是' + v.answer + '呀。',
}

function planPayload(plan, trip) {
  return {
    type: 'plan',
    plan: { kind: plan.kind, reason: plan.reason, params: plan.params, expectMin: plan.expectMin, trigger: plan.trigger },
    budget: { imagesLeft: imagesLeft(trip) },
  }
}

async function sayTurn(session, text, sendFn, speech) {
  const clean = filterOutput(speech)
  send(sendFn, { type: 'user_ack', displayText: text })
  send(sendFn, { type: 'state', phase: 'speaking' })
  send(sendFn, { type: 'assistant_delta', text: clean })
  send(sendFn, { type: 'assistant_done', text: clean, fastPath: false })
  speakSentences(sendFn, clean)
  updateLast(session, text, clean)
  send(sendFn, { type: 'done' })
  return clean
}



// 故事答题：孩子用自己的话（"天上那个亮亮的"）时，模型只负责映射到已有选项，
// 选哪个分支、要不要再问一次，仍归 story.js 的状态机。
const STORY_ANSWER_SKIP = /后来|接着|继续|然后|换个|再讲|不听|不要|停|唱|画|猜|为什么|怎么|换一个|讲个/

async function maybeResolveStoryAnswer(text, signal) {
  const said = String(text || '').trim()
  if (!said || said.length > 12 || STORY_ANSWER_SKIP.test(said)) return text
  let state
  try { state = storyStore.read() } catch { return text }
  const ask = state && state.pending && state.pending.ask
  if (!ask || !Array.isArray(ask.options) || ask.options.length < 2) return text
  try { if (matchChoice(said, ask)) return text } catch { return text }
  const resolved = await resolveStoryOption(said, ask, { signal })
  return resolved && resolved.option ? resolved.option : text
}

// 词表没把握、又正挂着谜语时，问一次大模型"这句话到底是什么意图"。
// 只在"可能有歧义"的窗口调用，平时不多花一次请求。
async function smartIntent(session, text, signal) {
  const base = classifyIntent(text)
  const pending = Boolean(session.trip && session.trip.riddle && session.trip.riddle.pending)
  if (!pending) return base
  if (String(text || '').trim().length < 3) return base
  if (base.kind === 'guess' || looksLikeGuess(text)) return base
  if (['song', 'story', 'draw', 'riddle', 'stop', 'safety'].includes(base.kind)) return base
  const model = await classifyIntentWithModel(text, { pendingRiddle: true, signal })
  if (!model) return base
  if (model.kind === 'guess') return { ...base, kind: 'guess', isGuess: true, confidence: model.confidence }
  if (['song', 'story', 'draw', 'question', 'chat'].includes(model.kind)) {
    return { ...base, kind: model.kind, confidence: model.confidence, model: true }
  }
  return base
}

// 返回 true = 这一轮已经被导演处理完；false = 交回原有管线
export async function runDirectorTurn(session, text, sendFn, signal, memory = []) {
  session.trip = session.trip || createTrip()
  const trip = session.trip
  trip.turnCount += 1
  const program = ensureProgram(trip)
  const intent = await smartIntent(session, text, signal)
  const plan = decide({ trip: directorTrip(trip), intent, program, trigger: 'utterance', text })

  // 孩子明确要干别的：谜语作废，别让一个旧状态一直挂着
  if (trip.riddle && ['song', 'story', 'draw', 'safety', 'stop'].includes(plan.kind)) trip.riddle = null

  if (plan.kind === 'safety') {
    log('director_safety', {})
    send(sendFn, planPayload(plan, trip))
    send(sendFn, { type: 'notice', level: 'safety', text: '孩子说不舒服，需要大人看一眼' })
    await sayTurn(session, text, sendFn, '奇奇马上告诉爸爸妈妈。你先别急，奇奇在这儿陪着你。')
    return true
  }

  if (plan.kind === 'stop') {
    send(sendFn, planPayload(plan, trip))
    await sayTurn(session, text, sendFn, '好，奇奇不说了。')
    return true
  }

  if (plan.kind === 'riddle') {
    const question = plan.params.question
    trip.riddle = { pending: { id: plan.params.riddleId, attempts: 0, atMin: directorTrip(trip).elapsedMin } }
    send(sendFn, planPayload(plan, trip))
    await sayTurn(session, text, sendFn, question)
    return true
  }

  if (plan.kind === 'riddle.judge') {
    const pending = trip.riddle && trip.riddle.pending
    if (!pending) return false
    const verdict = plan.params
    const reply = (RIDDLE_REPLY[verdict.verdict] || (() => '再想想看？'))(verdict)
    if (verdict.verdict === 'wrong') pending.attempts = (pending.attempts || 0) + 1
    if (verdict.verdict === 'correct' || verdict.verdict === 'reveal') {
      trip.riddleHistory.push(pending.id)
      trip.riddle = null
    }
    send(sendFn, planPayload(plan, trip))
    await sayTurn(session, text, sendFn, reply)
    return true
  }

  // 改画：导演直接执行，保证"在上一张上改"，而不是让模型重新画一张
  if (plan.kind === 'draw' && plan.params && plan.params.edit) {
    send(sendFn, planPayload(plan, trip))
    if (!trip.lastPrompt) {
      // 还没有上一张：当成一次普通画画，交给 ReAct，但额度照样要记
      trip.imagesUsed = (trip.imagesUsed || 0) + 1
      return false
    }
    const resolved = await resolveImageEdit(text, trip.lastPrompt, { signal })
    const prompt = (resolved && resolved.prompt) || (trip.lastPrompt + '，' + text)
    send(sendFn, { type: 'state', phase: 'tool' })
    let result = null
    try {
      const keys = (await import('./credentials.js')).getKeys()
      result = await executeTool('draw_image', { prompt }, { keys, session, turnText: text, send: sendFn, signal })
    } catch (error) {
      logError('director_draw_failed', error)
    }
    if (result && result.url) {
      trip.imagesUsed = (trip.imagesUsed || 0) + 1
      trip.lastPrompt = prompt
      trip.lastImage = result.url
      send(sendFn, { type: 'media', kind: 'image', url: result.url, caption: result.caption || '', provider: result.provider, degraded: Boolean(result.degraded) })
      await sayTurn(session, text, sendFn, '画好啦。看看是不是你想要的样子？')
    } else {
      await sayTurn(session, text, sendFn, (result && result.message) || '这次没画成，等会儿再试试好不好？')
    }
    return true
  }

  // 额度用完：导演就地挡下，不能把"想画"交给下游再失败一次
  if (plan.reason === 'budget.images' || (plan.kind === 'draw' && imagesLeft(trip) <= 0)) {
    send(sendFn, planPayload(plan, trip))
    await sayTurn(session, text, sendFn, plan.params?.say || '先不画啦，等会儿再画好不好？')
    return true
  }

  // 聊天 / 提问 / 画画 / 放歌：先亮出导演的判断，再交回原管线
  send(sendFn, planPayload(plan, trip))
  if (plan.kind === 'draw') trip.imagesUsed = (trip.imagesUsed || 0) + 1
  return false
}

export async function runTurn(session, rawText, sendFn, signal, memory = []) {
  let text = String(rawText || '').trim().slice(0, 300)
  if (!text) return
  // 唤醒词漏进指令时：只剩唤醒词就应一声，别当成问候回答；带内容就只处理后半句。
  const withoutWake = stripWakePhrase(text)
  if (withoutWake !== text) {
    if (!withoutWake) {
      send(sendFn, { type: 'user_ack', displayText: text })
      assistantMessage(sendFn, '嗯，我在。')
      updateLast(session, text, '嗯，我在。')
      send(sendFn, { type: 'done' })
      return
    }
    text = withoutWake
  }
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
  // 孩子在用自己的话答题时，先让模型映射到选项；判定仍归故事状态机。
  const storyText = session.mode === 'director' ? await maybeResolveStoryAnswer(text, signal) : text
  const storyTurn = planStoryTurn(storyText)
  if (storyTurn && storyTurn.ok) {
    if (session.mode === 'director') {
      session.trip = session.trip || createTrip()
      session.trip.turnCount += 1
      session.trip.riddle = null
      session.trip.storyChapter = (session.trip.storyChapter || 0) + 1
      send(sendFn, {
        type: 'plan',
        plan: { kind: 'story', reason: 'story.engine', params: { engine: 'story.js', chapter: session.trip.storyChapter }, expectMin: 4, trigger: 'utterance' },
        budget: { imagesLeft: imagesLeft(session.trip) },
      })
    }
    await runStoryTurn(session, text, sendFn, storyTurn)
    return
  }

  // 导演模式：非故事轮由导演先判断"该不该做、做什么"（安全/停止/谜语/预算在这里收口）
  if (session.mode === 'director') {
    const handled = await runDirectorTurn(session, text, sendFn, signal, memory)
    if (handled) return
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

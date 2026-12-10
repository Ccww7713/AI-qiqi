// 故事状态机：决定"这一轮讲哪一段"，读写都在 story-store。
// 内容全部来自 story-scripts.js；模型只负责把 text 讲出来，不负责编。
import { FIXED_SERIES, SERIES_BY_ID } from './story-scripts.js'
import { storyStore } from './story-store.js'
import { memoryStore } from './memory-store.js'
import { isSensitive } from '../public/memory-rules.js'
import { classifyIntent } from './intent.js'

const NEW_STORY = /换(个|一个)?故事|新(的)?故事|另一个故事|再讲一个|重新讲|换一个/
const PERSONAL = /我和奇奇|我的故事|关于我|讲我的|我自己的故事/
const WANT_STORY = /讲(个|一个)?故事|讲故事|想听故事|听个故事|来个故事/
// “不想听故事了”里也含“想听故事”，必须先识别否定，否则退出不了。
// 明确带“故事”的：任何时候都按退出故事处理
const STOP_STORY = /不(想|要)?听(这个|那个)?故事|不想听故事|不听故事|别(讲|说)故事|不要讲(故事)?|不讲了|停(一下|下)?故事|停止讲故事|不想说故事/
// 含糊的（不听了/别说了）：只有故事正在进行时才算退出故事，别抢音乐的停。
const STOP_SOFT = /不想听了|不听了|别说了/
// 暂停：先收个尾，下次接着讲；和“不想听了”不是一回事。
const PAUSE_STORY = /等(一)?会(儿)?再讲|待(一)?会(儿)?再讲|一会儿再讲|等(一)?会(儿)?(再)?讲|先不讲了|先停一下|停(一下|一停|下|下来)|暂停|休息一下|晚点再讲|回头再讲|下次再讲|等会儿说|待会儿说/
const CONTINUE = /继续|接着|后来|然后|下面呢|再往下|还讲|讲(个|一个)?故事/
// 这几类话一出现，说明孩子想聊别的，故事状态要先让开。
const GAME = /游戏|捉迷藏|积木|拼图|玩(一)?会|玩个/
// 孩子不会 / 不想选：直接帮他选，别让一个 3 岁的小孩卡在选择题上。
const UNSURE = /不知道|不晓得|不清楚|随便|都行|都可以|你选|你帮|猜不到|想不到|没想好|不懂|不会|告诉我|你说吧|什么呀|忘啦/
const YES = /^(好|好呀|要|想|可以|行|听|嗯|当然)/
const NO = /不要|不想|不听了|换一个|换别的|算了|不要了|不听/

const stripPunctuation = (text) => String(text || '').replace(/[\s，。！？、,.!?~～"“”'‘’]/g, '')

export function matchChoice(text, ask) {
  const said = stripPunctuation(text)
  if (!said || !ask || !Array.isArray(ask.options)) return null
  for (const option of ask.options) {
    const words = [option.label, ...(option.keywords || [])].map(stripPunctuation).filter(Boolean)
    for (const word of words) {
      if (said === word) return option.label
      if (said.length >= 2 && word.length >= 2 && (said.includes(word) || word.includes(said))) return option.label
    }
  }
  return null
}

function otherIntent(text) {
  const kind = classifyIntent(text).kind
  if (['song', 'draw', 'riddle', 'question', 'sleep', 'fear', 'safety', 'stop'].includes(kind)) return true
  return GAME.test(text)
}

export function decideStoryAction(text, state = {}) {
  const said = String(text || '').trim()
  const pending = state.pending || null

  if (PAUSE_STORY.test(said)) return { type: 'pause-story' }
  if (STOP_STORY.test(said)) return { type: 'stop-story' }
  if ((pending || state.current) && STOP_SOFT.test(said)) return { type: 'stop-story' }

  if (pending && pending.kind === 'resume') {
    const option = matchChoice(said, pending.ask)
    if (option) return { type: 'resume-answer', option }
    if (otherIntent(said)) return { type: 'leave-story' }
    if (CONTINUE.test(said)) return { type: 'resume' }
    if (NEW_STORY.test(said)) return { type: 'pick-ask' }
    if (PERSONAL.test(said)) return { type: 'personal' }
    return { type: 'resume-answer', option: '继续上次' }
  }

  if (pending && pending.kind === 'pick') {
    const option = matchChoice(said, pending.ask)
    if (option) return { type: 'pick', option }
    if (otherIntent(said)) return { type: 'leave-story' }
    if (NEW_STORY.test(said)) return { type: 'pick-more' }
    if (PERSONAL.test(said)) return { type: 'personal' }
    return { type: 'pick-more' }
  }

  if (pending && pending.kind === 'offer') {
    const option = matchChoice(said, pending.ask)
    if (option) return { type: 'offer-answer', option }
    if (NO.test(said)) return { type: 'offer-decline' }
    if (YES.test(said)) return { type: 'offer-accept' }
  }

  if (pending && pending.kind !== 'offer') {
    const option = matchChoice(said, pending.ask)
    if (option) return { type: 'answer', option }
    if (UNSURE.test(said)) return { type: 'auto', option: pending.ask.options[0].label }
    // 孩子在说别的事（唱歌/画画/提问/玩游戏）→ 故事先让开，别硬追问
    if (otherIntent(said)) return { type: 'leave-story' }
    // 中途又说“讲个故事”：别默默跳过问题，先问要不要继续/换新的
    if (WANT_STORY.test(said) && !/接着|继续|后来|然后/.test(said)) return { type: 'ask' }
    if (CONTINUE.test(said)) return { type: 'skip' }
    if (NEW_STORY.test(said)) return { type: 'restart' }
    if (PERSONAL.test(said)) return { type: 'personal' }
    // 答了一个不在选项里的词：第一次给台阶，第二次直接帮他选，别反复问。
    if ((pending.attempts || 0) >= 1) return { type: 'auto', option: pending.ask.options[0].label }
    return { type: 'reask' }
  }

  if (PERSONAL.test(said)) return { type: 'personal' }
  if (WANT_STORY.test(said) && !STOP_STORY.test(said)) return { type: 'ask' }
  if (NEW_STORY.test(said)) return { type: 'restart' }
  if (state.current) {
    if (otherIntent(said)) return { type: 'start' }
    return { type: 'continue' }
  }
  return { type: 'start' }
}

export function cleanName(text) {
  const name = String(text || '')
    .replace(/^(我叫|我的名字是|名字叫|就叫|叫)/, '')
    .replace(/[\s，。！？、,.!?~～"“”'‘’0-9]/g, '')
    .trim()
  if (!name || name.length > 8) return ''
  if (!/^[\u4e00-\u9fa5A-Za-z]+$/.test(name)) return ''
  if (isSensitive(name)) return ''
  return name
}

function nameFromMemory(memory) {
  try {
    const fact = memory.list().facts.find((row) => row.factKey === 'child.nickname')
    const match = fact && String(fact.content || '').match(/叫作(.+)$/)
    return match ? cleanName(match[1]) : ''
  } catch {
    return ''
  }
}

function nextPosition(series, chapter, beat) {
  const beats = series.chapters[chapter].beats.length
  if (beat + 1 < beats) return { chapter, beat: beat + 1, done: false }
  const nextChapter = chapter + 1
  if (nextChapter < series.chapters.length) return { chapter: nextChapter, beat: 0, done: false }
  return { chapter, beat, done: true }
}

const labelOf = (option) => (typeof option === 'string' ? option : (option && option.label) || '')
const askTail = (ask) => (ask ? ' ' + ask.q + '是' + labelOf(ask.options[0]) + '，还是' + labelOf(ask.options[1]) + '？' : '')

// 选对了要像真的在聊天，而不是只复述一遍。
const ACKS = [
  (option) => '答对啦！就是' + option + '。',
  (option) => '你真聪明！那就' + option + '。',
  (option) => '好主意！就' + option + '吧。',
  (option) => '是的就是' + option + '。',
]

function lastSentence(text) {
  const sentences = String(text || '').match(/[^。！？!?]+[。！？!?]?/g) || []
  return (sentences[sentences.length - 1] || '').trim().slice(0, 60)
}

function buildResult(series, chapter, beat, text, extra = {}) {
  const ch = series.chapters[chapter]
  const item = ch.beats[beat]
  const ask = item.ask ? { q: item.ask.q, options: item.ask.options.map((option) => option.label) } : null
  return {
    ok: true,
    series: series.title,
    seriesId: series.id,
    chapter: chapter + 1,
    chapterCount: series.chapters.length,
    chapterTitle: ch.title.replace(/\{name\}/g, extra.name || ''),
    beat: beat + 1,
    beatCount: ch.beats.length,
    progress: '第' + (chapter + 1) + '章 · 第' + (beat + 1) + '段',
    text,
    say: text + askTail(ask),
    ask,
    image: series.cover,
    scene: item.scene,
    chapterStart: beat === 0,
    finished: false,
  }
}

function deliver(store, series, chapter, beat, { prefix = '', choice = '', choiceBeat = 0 } = {}) {
  const ch = series.chapters[chapter]
  if (!ch || !ch.beats[beat]) return { ok: false, message: '这一段故事不存在' }
  const item = ch.beats[beat]
  const name = store.personalName() || '小朋友'
  const body = String(item.text).replace(/\{name\}/g, name)
  const text = (prefix || '') + body
  const next = nextPosition(series, chapter, beat)
  store.setPaused(false)

  const previous = store.progress(series.id)
  const choices = Array.isArray(previous.choices) ? previous.choices.slice() : []
  if (choice) choices.push({ chapter, beat: choiceBeat, option: choice })
  store.setProgress(series.id, {
    chapter: next.chapter,
    beat: next.beat,
    done: next.done,
    choices,
    recap: lastSentence(body),
  })
  if (item.ask) {
    store.setPending({ series: series.id, chapter, beat, ask: item.ask, at: Date.now(), attempts: 0 })
  } else {
    store.clearPending()
  }

  return buildResult(series, chapter, beat, text, { name })
}

function start(store, id) {
  const series = SERIES_BY_ID[id]
  if (!series) return { ok: false, message: '没有这个故事' }
  store.setCurrent(id)
  store.setProgress(id, { chapter: 0, beat: 0, done: false, choices: [], recap: '' })
  store.clearPending()
  return deliver(store, series, 0, 0)
}

function unfinished(store, seriesId) {
  const progress = store.progress(seriesId)
  return Boolean(progress) && !progress.done && (progress.chapter > 0 || progress.beat > 0)
}

function askResume(store, series) {
  const progress = store.progress(series.id)
  const recap = progress.recap || ''
  const paused = store.paused()
  const lead = paused
    ? '《' + series.title + '》还在等你呢。' + (recap ? '刚才讲到' + recap : '')
    : '上次的《' + series.title + '》还没讲完。' + (recap ? '我们讲到了' + recap : '')
  const ask = {
    q: '上次的《' + series.title + '》还没讲完，要接着听吗？',
    options: [
      { label: '继续上次', keywords: ['继续', '接着', '上次', '要', '听'] },
      { label: '听个新的', keywords: ['新的', '换', '别的', '不要', '不'] },
    ],
  }
  store.setPending({ kind: 'resume', seriesId: series.id, ask, at: Date.now() })
  return {
    ok: true,
    menu: 'resume',
    series: series.title,
    seriesId: series.id,
    image: series.cover,
    text: lead,
    say: lead + '要接着听，还是听个新的？',
    ask: { q: ask.q, options: ask.options.map((option) => option.label) },
  }
}

function askPick(store, offset = 0) {
  const total = FIXED_SERIES.length
  const startIndex = ((offset % total) + total) % total
  const picks = [0, 1, 2].map((step) => FIXED_SERIES[(startIndex + step) % total])
  const ask = {
    q: '想听哪个故事呀？',
    options: picks.map((series) => ({ label: series.title, keywords: [] })),
  }
  store.setPending({ kind: 'pick', ask, ids: picks.map((series) => series.id), at: Date.now() })
  const names = picks.map((series) => series.title)
  return {
    ok: true,
    menu: 'pick',
    text: '想听哪个故事呀？',
    say: '想听哪个故事呀？' + names[0] + '、' + names[1] + '，还是' + names[2] + '？',
    ask: { q: ask.q, options: names },
  }
}

function resume(store) {
  const pending = store.pending() || {}
  const series = SERIES_BY_ID[pending.seriesId || store.read().current]
  if (!series) return askPick(store, 0)
  const progress = store.progress(series.id)
  if (!progress || progress.done) return askPick(store, 0)
  const recap = progress.recap || series.chapters[progress.chapter]?.title || ''
  const paused = store.paused()
  store.clearPending()
  const prefix = paused
    ? '我们回来啦。' + (recap ? '上次讲到' + recap : '') + '接着讲——'
    : (recap ? '我们上次讲到了——' + recap : '我们接着上次讲。')
  return deliver(store, series, progress.chapter, progress.beat, { prefix })
}

// 主动提议自创故事：系列讲完、或者连着换了两个都不喜欢时。
function offerPersonal(store, extra = {}) {
  const ask = {
    q: '要不要听一个你和我一起的故事？',
    options: [
      { label: '好呀', keywords: ['好', '要', '想', '听', '可以', '行'] },
      { label: '再换一个', keywords: ['换', '别的', '不要', '不'] },
    ],
  }
  store.setPending({ kind: 'offer', ask, at: Date.now() })
  const head = extra.finished ? '这个故事讲完啦。' : '我们换了两个故事啦。'
  return {
    ok: true,
    offer: true,
    finished: Boolean(extra.finished),
    series: extra.series,
    seriesId: extra.seriesId,
    image: extra.image,
    text: head + ask.q,
    say: head + ask.q + '想听就说好呀，不想听就说再换一个。',
    ask: { q: ask.q, options: ask.options.map((option) => option.label) },
  }
}

function nextSeries(store) {
  const currentIndex = FIXED_SERIES.findIndex((series) => series.id === store.read().current)
  return FIXED_SERIES[(currentIndex + 1) % FIXED_SERIES.length]
}

function restart(store) {
  const count = store.restarts() + 1
  store.setRestarts(count)
  if (count >= 2) return offerPersonal(store, {})
  return start(store, nextSeries(store).id)
}

function personal(store, memory) {
  const name = store.personalName() || nameFromMemory(memory)
  if (!name) {
    store.setAwaitingName(true)
    return {
      ok: true,
      needName: true,
      text: '好呀。先告诉我一个你喜欢的名字，故事里的小朋友就叫这个名字。比如小恐龙。',
      say: '好呀。先告诉我一个你喜欢的名字，故事里的小朋友就叫这个名字。比如小恐龙。',
    }
  }
  store.setPersonalName(name)
  return start(store, 'me')
}

function finishName(text, store, memory) {
  const name = cleanName(text)
  if (!name) {
    return {
      ok: true,
      needName: true,
      text: '这个名字奇奇记不住呀。换一个短短的好不好？比如小恐龙。',
      say: '这个名字奇奇记不住呀。换一个短短的好不好？比如小恐龙。',
    }
  }
  store.setAwaitingName(false)
  store.setPersonalName(name)
  try {
    memory.saveFact({ factKey: 'child.nickname', content: '孩子想被叫作' + name, importance: 0.9 })
  } catch {}
  return start(store, 'me')
}

// 确定性故事轮：命中就由服务端直接出正文，不让模型即兴发挥。
// 返回 null 表示"这一轮不是故事"，交回正常对话。
export function planStoryTurn(text = '', { store = storyStore, memory = memoryStore } = {}) {
  const state = store.read()
  const said = String(text || '').trim()
  if (state.awaitingName) return tellStory({ text: said, store, memory })

  const action = decideStoryAction(said, state)
  const storyish = /讲故事|讲个故事|讲一个|接着讲|继续讲|继续上次|接着上次|上次讲到|后来呢|然后呢|换个故事|再讲一个|我和奇奇|我的故事/.test(said)

  // 孩子想聊别的：清掉待答，把这轮交回正常对话
  if (action.type === 'leave-story') {
    tellStory({ text: said, store, memory })
    return null
  }
  if (action.type === 'stop-story' || action.type === 'pause-story') return tellStory({ text: said, store, memory })

  const deterministic = ['answer', 'skip', 'auto', 'offer-answer', 'offer-accept', 'offer-decline', 'resume-answer', 'resume', 'pick', 'pick-more', 'ask', 'pick-ask']
  if (deterministic.includes(action.type)) return tellStory({ text: said, store, memory })
  if (action.type === 'reask') {
    // 孩子说“我想听歌/画画”时别抢过来再问一遍；只有像在猜、或者没听懂时才由故事轮接管。
    const kind = classifyIntent(said).kind
    if (kind === 'chat' || kind === 'unknown' || kind === 'question') {
      return tellStory({ text: said, store, memory })
    }
  }
  if (action.type === 'restart' || action.type === 'personal') return tellStory({ text: said, store, memory })
  if (action.type === 'continue' && storyish) return tellStory({ text: said, store, memory })
  if (action.type === 'start' && storyish) return tellStory({ text: said, store, memory })
  return null
}

// 给 userPayload 的硬提示：命中故事意图/待答/等代称时，逼模型调工具。
export function storyPromptHint(text = '') {
  try {
    const state = storyStore.read()
    if (state.awaitingName) return '孩子在说故事里的小朋友叫什么名字：本轮必须调用 tell_story，把这句话当代称。'
    if (state.pending?.kind === 'resume') return '奇奇刚问要不要继续上次的故事：如果孩子在回答，必须调用 tell_story。'
    if (state.pending?.kind === 'pick') return '奇奇刚问想听哪个故事：如果孩子在说故事名，必须调用 tell_story。'
    if (state.pending?.kind === 'offer') return '奇奇刚问要不要听一个你和我一起的故事：如果孩子在回答，必须调用 tell_story。'
    if (state.pending) return '上一轮奇奇问了故事里的问题：如果孩子在回答，必须调用 tell_story，把这句话当答案。'
    const said = String(text || '')
    if (/讲(个|一个)?故事|讲故事|接着讲|继续讲|继续上次|接着上次|后来呢|然后呢|换个故事|再讲一个|我和奇奇|我的故事/.test(said)) {
      return '孩子想听故事：本轮必须调用 tell_story，不要自己编故事。'
    }
  } catch {}
  return ''
}

// 工具入口：模型调用 tell_story() 时走这里。
export function tellStory({ text = '', store = storyStore, memory = memoryStore } = {}) {
  const state = store.read()
  const said = String(text || '').trim()

  if (state.awaitingName) return finishName(said, store, memory)

  const action = decideStoryAction(said, state)
  const current = state.current ? SERIES_BY_ID[state.current] : null

  if (action.type === 'pause-story') {
    store.clearPending()
    store.setPaused(Boolean(current))
    const text = current
      ? '好呀，那我们等会儿再讲。《' + current.title + '》先停在这儿，下次接着讲。'
      : '好呀，想听的时候再叫奇奇。'
    return { ok: true, paused: true, text, say: text }
  }
  if (action.type === 'stop-story') {
    store.clearPending()
    store.setPaused(false)
    return {
      ok: true,
      exitStory: true,
      text: '好呀，那我们不讲故事了。想玩点什么？',
      say: '好呀，那我们不讲故事了。想玩点什么？',
    }
  }
  if (action.type === 'leave-story') {
    store.clearPending()
    return { ok: true, leave: true, message: '孩子想聊别的，故事先停在这里' }
  }

  // 提议还挂着，但孩子说别的：撤掉提议，按正常流程走。
  if (state.pending?.kind === 'offer' && !action.type.startsWith('offer-')) {
    store.clearPending()
    store.setRestarts(0)
  }

  if (action.type === 'offer-accept') {
    store.clearPending()
    store.setRestarts(0)
    return personal(store, memory)
  }
  if (action.type === 'offer-answer') {
    store.clearPending()
    store.setRestarts(0)
    return action.option === '好呀' ? personal(store, memory) : start(store, nextSeries(store).id)
  }
  if (action.type === 'offer-decline') {
    store.clearPending()
    store.setRestarts(0)
    return start(store, nextSeries(store).id)
  }

  if (action.type === 'ask') {
    if (current && unfinished(store, current.id)) return askResume(store, current)
    return askPick(store, 0)
  }
  if (action.type === 'resume-answer') {
    if (action.option === '继续上次') return resume(store)
    return askPick(store, 0)
  }
  if (action.type === 'resume') return resume(store)
  if (action.type === 'pick') {
    const pending = state.pending || {}
    const index = (pending.ask.options || []).findIndex((option) => labelOf(option) === action.option)
    const id = (pending.ids || [])[index]
    return id ? start(store, id) : askPick(store, 0)
  }
  if (action.type === 'pick-more') {
    const pending = state.pending || {}
    const used = (pending.ids || []).length
    return askPick(store, used)
  }
  if (action.type === 'pick-ask') return askPick(store, 0)

  if (action.type === 'answer') {
    const pending = state.pending
    const series = SERIES_BY_ID[pending.series]
    const ack = ACKS[(pending.chapter * 3 + pending.beat) % ACKS.length](action.option)
    return deliver(store, series, pending.chapter, pending.beat + 1, {
      prefix: ack,
      choice: action.option,
      choiceBeat: pending.beat,
    })
  }
  if (action.type === 'auto') {
    store.setRestarts(0)
    const pending = state.pending
    const series = SERIES_BY_ID[pending.series]
    return deliver(store, series, pending.chapter, pending.beat + 1, {
      prefix: '没关系，那奇奇帮你选——' + action.option + '。',
      choice: action.option,
      choiceBeat: pending.beat,
    })
  }
  if (action.type === 'restart') return restart(store)
  if (action.type === 'personal') return personal(store, memory)

  if (current && action.type === 'reask') {
    const pending = state.pending
    const next = { ...pending, attempts: (pending.attempts || 0) + 1 }
    store.setPending(next)
    const ask = { q: pending.ask.q, options: pending.ask.options.map((option) => option.label) }
    const text = '没关系，猜哪个都行。'
    return {
      ok: true,
      reask: true,
      series: current.title,
      seriesId: current.id,
      text,
      say: text + askTail({ q: ask.q, options: pending.ask.options }),
      ask,
      image: current.cover,
      finished: false,
    }
  }
  if (current && action.type === 'skip') {
    store.setRestarts(0)
    const pending = state.pending
    return deliver(store, current, pending.chapter, pending.beat + 1)
  }
  if (current && action.type === 'continue') {
    const progress = store.progress(current.id)
    if (progress.done) return offerPersonal(store, { finished: true, series: current.title, seriesId: current.id, image: current.cover })
    const recap = progress.recap || ''
    const paused = store.paused()
    store.clearPending()
    return deliver(store, current, progress.chapter, progress.beat, {
      prefix: paused
        ? '我们回来啦。' + (recap ? '上次讲到' + recap : '') + '接着讲——'
        : (recap ? '我们上次讲到了——' + recap : ''),
    })
  }

  return askPick(store, 0)
}

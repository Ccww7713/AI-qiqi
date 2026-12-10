// 导演：决定"这一段演什么"（纯函数，无 IO、无随机、无时钟）。
// 模型只负责内容，不负责结构；规则优先级固定，可回放、可单测。
import { classifyIntent, isRequest, looksLikeGuess } from './intent.js'
import { nextSlot, SLOT_COOLDOWN_MIN } from './program.js'
import { judgeRiddle, pickRiddle } from './riddle.js'

const DEFAULT_BUDGET = { imagesLeft: 2, turnsLeft: 40, ttsCharsLeft: 9000 }
const WORLDS = ['森林恐龙', '海底世界', '太空', '城堡', '恐龙幼儿园', '小小修理店']

const COST = { story: 480, song: 40, riddle: 120, draw: 20, chat: 120, repair: 40, safety: 30, stop: 20, rest: 60 }
const EXPECT = { story: 4, song: 3, riddle: 2.5, draw: 2, chat: 2, repair: 1, safety: 0.3, stop: 0.2, rest: 1 }

const RIDDLE_TTL_MIN = 3

function round(n) { return Math.round(n * 10) / 10 }

function make(kind, ctx, extra = {}) {
  const cost = { images: 0, ttsChars: COST[kind] || 100, ...(extra.cost || {}) }
  return {
    kind,
    atMin: ctx.atMin,
    trigger: ctx.trigger,
    reason: extra.reason || kind,
    expectMin: extra.expectMin ?? EXPECT[kind] ?? 2,
    params: extra.params || {},
    cost,
  }
}

function storyPlan(trip, ctx, reason, { continueStory = false } = {}) {
  const inProgress = Boolean(trip.story && trip.story.inProgress)
  const resume = Boolean(continueStory && inProgress)
  const chapter = resume ? (trip.story.chapter || 0) + 1 : 1
  const world = resume
    ? (trip.story.world || WORLDS[0])
    : WORLDS[(trip.storyCount || 0) % WORLDS.length]
  return make('story', ctx, { reason, params: { world, chapter, resume } })
}

export function decide({ trip = {}, intent, program, trigger = 'utterance', text = '' } = {}) {
  const atMin = round(trip.elapsedMin || 0)
  const budget = { ...DEFAULT_BUDGET, ...(trip.budget || {}) }
  const it = intent || classifyIntent(text)
  const ctx = { atMin, trigger, budget }

  // P0 安全：不经过模型、不排队、立即升级
  if (it.kind === 'safety') {
    return make('safety', ctx, {
      reason: 'safety',
      params: { escalate: true, say: '奇奇马上告诉爸爸妈妈。' },
    })
  }

  // P1 停止：本地收尾，不花一轮模型
  if (it.kind === 'stop') {
    return make('stop', ctx, { reason: 'child.stop', params: { silent: true } })
  }

  // P2 休息：计时到就换安静的
  if ((trip.restRemainingMin || 0) > 0) {
    return make('rest', ctx, { reason: 'rest', params: { minutesLeft: round(trip.restRemainingMin) } })
  }

  // P3 谜语进行中：只有"像猜答案"的话才交给状态机判，别的问题先算放弃
  const pending = trip.riddle && trip.riddle.pending
  const expired = pending && atMin - (pending.atMin || 0) >= RIDDLE_TTL_MIN
  const guess = it.kind === 'guess' || it.isGuess === true || looksLikeGuess(text)
  if (pending && !expired && guess) {
    const verdict = judgeRiddle({ riddleId: pending.id, text, attempts: pending.attempts || 0 })
    return make('riddle.judge', ctx, {
      reason: 'riddle.' + verdict.verdict,
      expectMin: verdict.verdict === 'correct' ? 0.6 : 1.2,
      params: verdict,
    })
  }

  // P3.5 改画：在上一张上改，不是重新画一张（有没有上一张由调用方判断）
  if (it.kind === 'edit') {
    if (budget.imagesLeft <= 0) {
      return make('chat', ctx, {
        reason: 'budget.images',
        params: { deflect: 'image', say: '今天先不画啦，等会儿再改好不好？' },
      })
    }
    return make('draw', ctx, { reason: 'child.edit', params: { edit: true, instruction: text } })
  }

  // P4 孩子的明确请求（受配额约束）
  if (isRequest(it.kind)) {
    if (it.kind === 'story') return storyPlan(trip, ctx, 'child.request', { continueStory: it.slots?.continueStory })
    if (it.kind === 'song') return make('song', ctx, { reason: 'child.request', params: { mood: '欢快' } })
    if (it.kind === 'sleep') return make('sleep', ctx, { reason: 'child.request', params: { minutes: 5 } })
    if (it.kind === 'fear') return make('chat', ctx, { reason: 'child.fear', params: { mode: 'comfort' } })
    if (it.kind === 'question') return make('chat', ctx, { reason: 'child.question', params: { mode: 'answer', text } })
    if (it.kind === 'riddle') {
      const picked = pickRiddle({ seed: (trip.riddleHistory || []).length + 1, exclude: trip.riddleHistory || [] })
      return make('riddle', ctx, { reason: 'child.request', params: { riddleId: picked.id, question: picked.q } })
    }
    if (it.kind === 'draw') {
      if (budget.imagesLeft <= 0) {
        return make('chat', ctx, {
          reason: 'budget.images',
          params: { deflect: 'image', say: '先不画啦，等会儿再画好不好？' },
          cost: { ttsChars: 40, images: 0 },
        })
      }
      return make('draw', ctx, { reason: 'child.request', params: { prompt: text }, cost: { images: 1 } })
    }
  }

  // P5 节目单：没人说话时按排片推进
  if (trigger === 'slot' && (trip.turnCount || 0) > 0) {
    const after = (trip.lastEndMin ?? -Infinity) + SLOT_COOLDOWN_MIN
    const slot = nextSlot(program, trip.covered || [], after)
    if (slot) {
      if (slot.kind === 'story') return storyPlan(trip, ctx, 'program.slot', { continueStory: true })
      if (slot.kind === 'riddle') {
        const picked = pickRiddle({ seed: (trip.riddleHistory || []).length + 2, exclude: trip.riddleHistory || [] })
        return make('riddle', ctx, { reason: 'program.slot', params: { riddleId: picked.id, question: picked.q } })
      }
      if (slot.kind === 'song') return make('song', ctx, { reason: 'program.slot', params: { mood: '轻快' } })
      if (slot.kind === 'draw' && budget.imagesLeft > 0) {
        return make('draw', ctx, { reason: 'program.slot', params: { prompt: '奇奇自己想画的一张图' } })
      }
      return make('chat', ctx, { reason: 'program.slot', params: { mode: 'smalltalk' } })
    }
  }

  // P6 上一轮没听清
  if (trip.lastUnclear) {
    return make('repair', ctx, { reason: 'asr.unclear', params: { say: '奇奇刚才没听清，再说一次好不好？' } })
  }

  // P7 默认聊天
  return make('chat', ctx, { reason: 'default', params: { mode: 'chat', text } })
}

const KIND_LABEL = {
  story: '讲故事', song: '放歌', riddle: '出谜语', 'riddle.judge': '判谜',
  draw: '画画', chat: '聊天', repair: '重听', safety: '安全直达', stop: '收声',
  rest: '休息', sleep: '哄睡',
}
const VERDICT_LABEL = { correct: '猜中了', wrong: '猜错·给提示', hint: '想要提示', reveal: '公布答案' }

export function explain(plan) {
  const head = KIND_LABEL[plan.kind] || plan.kind
  if (plan.kind === 'story') return head + ' · ' + plan.params.world + ' 第' + plan.params.chapter + '章'
  if (plan.kind === 'riddle.judge') return head + ' · ' + (VERDICT_LABEL[plan.params.verdict] || plan.params.verdict)
  if (plan.reason === 'budget.images') return head + ' · 预算拦截'
  return head
}

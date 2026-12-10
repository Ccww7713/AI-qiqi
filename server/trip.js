// 行程（Trip）：跨轮状态的唯一容器。导演需要"这一段路"的上下文，而不是"这一轮"。
// 纯内存 + 可快照；不写对话原文，只记账。
import { buildProgram, nextSlot, SLOT_COOLDOWN_MIN } from './program.js'

export function createTrip({ id } = {}) {
  return {
    id: id || 't_' + Math.random().toString(36).slice(2, 8),
    startedAt: Date.now(),
    turnCount: 0,
    storyChapter: 0,
    imagesUsed: 0,
    covered: [],
    riddle: null,
    riddleHistory: [],
    lastUnclear: false,
    lastEndMin: null,
    lastAdvanceAt: 0,
    program: null,
    lastPrompt: '',
    lastImage: '',
    budget: { images: 2, turns: 40 },
  }
}

export function timeOfDay(now = new Date()) {
  const hour = now.getHours()
  if (hour < 12) return 'morning'
  if (hour < 19) return 'afternoon'
  return 'night'
}

export function ensureProgram(trip, now = new Date()) {
  if (!trip.program) {
    trip.program = buildProgram({ durationMin: 45, timeOfDay: timeOfDay(now), seed: 7 })
  }
  return trip.program
}

export function elapsedMin(trip, now = Date.now()) {
  const mins = (now - trip.startedAt) / 60000
  return Math.round(Math.max(0, mins) * 10) / 10
}

export function imagesLeft(trip) {
  return Math.max(0, (trip.budget?.images ?? 3) - (trip.imagesUsed || 0))
}

// 给导演的只读视图（导演是纯函数，不能碰 trip 本身）
export function directorTrip(trip, now = Date.now()) {
  ensureProgram(trip, new Date(now))
  return {
    elapsedMin: elapsedMin(trip, now),
    turnCount: trip.turnCount,
    storyCount: trip.storyCount || 0,
    budget: { imagesLeft: imagesLeft(trip), ttsCharsLeft: 9000, turnsLeft: 40 },
    covered: trip.covered,
    story: trip.storyChapter ? { inProgress: true, chapter: trip.storyChapter } : null,
    riddle: trip.riddle,
    riddleHistory: trip.riddleHistory,
    lastUnclear: false,
    restRemainingMin: 0,
    lastEndMin: trip.lastEndMin,
  }
}

export function coverUntil(trip, endMin) {
  const program = ensureProgram(trip)
  for (const slot of program.slots) {
    if (slot.atMin < endMin && !trip.covered.includes(slot.id)) trip.covered.push(slot.id)
  }
}

// 安静时该不该主动开口：只报"节目单到点了"，内容由调用方决定。
export function nextIdleOffer(trip, now = Date.now()) {
  const program = ensureProgram(trip, new Date(now))
  const mins = elapsedMin(trip, now)
  const after = (trip.lastEndMin ?? -Infinity) + SLOT_COOLDOWN_MIN
  const slot = nextSlot(program, trip.covered, after)
  if (!slot) return null
  return { slot, due: slot.atMin <= mins + 0.2 }
}

export function tripView(trip, now = Date.now()) {
  ensureProgram(trip, new Date(now))
  return {
    id: trip.id,
    minutes: elapsedMin(trip, now),
    turns: trip.turnCount,
    storyChapter: trip.storyChapter,
    imagesUsed: trip.imagesUsed,
    imagesLeft: imagesLeft(trip),
    riddleOpen: Boolean(trip.riddle),
    nextSlot: (() => {
      const next = nextSlot(trip.program, trip.covered, (trip.lastEndMin ?? -Infinity) + SLOT_COOLDOWN_MIN)
      return next ? { atMin: next.atMin, kind: next.kind } : null
    })(),
  }
}

export const IDLE_OFFER_TEXT = {
  story: '要不要接着听故事呀？说「后来呢」就可以。',
  riddle: '要不要猜个谜语？说「猜谜语」就行。',
  song: '要不要听首儿歌呀？说「唱首歌」就可以。',
  chat: '奇奇在这儿呢，想聊什么都可以。',
}

// 节目单：按行程时长/时段排片（纯函数）。
// 只决定"什么时候该换一种内容"，不决定"具体说什么"。
// startMin：排片从行程的第一句话开始算，不是从上车开始（不然车还没启动奇奇就自己讲起来了）。

const TEMPLATES = {
  morning: ['story', 'song', 'riddle', 'chat', 'story', 'song', 'riddle'],
  afternoon: ['story', 'riddle', 'song', 'story', 'draw', 'chat'],
  night: ['song', 'story', 'song', 'story'],
}

const EXPECT_MIN = { story: 4, song: 3, riddle: 2.5, chat: 2.5, draw: 2 }

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function buildProgram({ durationMin = 30, timeOfDay = 'morning', seed = 1, startMin = 0 } = {}) {
  const template = TEMPLATES[timeOfDay] || TEMPLATES.morning
  const rnd = mulberry32(seed)
  const slots = []
  let at = 0
  let i = 0
  while (at < durationMin - 1 && slots.length < 10) {
    const kind = template[i % template.length]
    const jitter = (rnd() - 0.5) * 0.6
    const expectMin = EXPECT_MIN[kind] || 2.5
    slots.push({
      id: 's' + (slots.length + 1),
      atMin: Math.round((startMin + at) * 10) / 10,
      kind,
      expectMin: Math.round((expectMin + jitter) * 10) / 10,
    })
    at += expectMin + 1 + (kind === 'chat' ? 1 : 0)
    i += 1
  }
  return {
    durationMin,
    timeOfDay,
    slots,
    notes: timeOfDay === 'night' ? ['夜间不出画画', '第一段先放轻的歌'] : [],
  }
}

// 刚说完一段，不要立刻自己接话——留 48 秒的呼吸。
export const SLOT_COOLDOWN_MIN = 0.8

export function nextSlot(program, covered = [], afterMin = -Infinity) {
  return (program?.slots || []).find(slot => !covered.includes(slot.id) && slot.atMin >= afterMin) || null
}

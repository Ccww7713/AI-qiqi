// 导演影子回放：拿一段模拟行程，看导演会怎么排片。
// 用法：node scripts/replay-director.mjs
// 这是"影子模式"的离线版——只计算 plan，不发声、不调模型。
import { decide, explain } from '../server/director.js'
import { buildProgram, nextSlot, SLOT_COOLDOWN_MIN } from '../server/program.js'

const DURATION_MIN = 32
const TIME_OF_DAY = 'morning'
const SEED = 7

const EVENTS = [
  { t: 0.6, text: '你好奇奇，讲个故事吧' },
  { t: 2.4, text: '后来呢' },
  { t: 4.8, text: '唱首歌吧' },
  { t: 7.2, text: '停一下' },
  { t: 7.6, text: '换个故事吧' },
  { t: 10.2, text: '猜个谜语' },
  { t: 11.4, text: '是小狗吗' },
  { t: 12.2, text: '是香蕉' },
  { t: 13.4, text: '画一只霸王龙' },
  { t: 15.2, text: '再画一只翼龙' },
  { t: 17.2, text: '画个火山' },
  { t: 18.8, text: '为什么天会黑呀' },
  { t: 20.6, text: '', unclear: true },
  { t: 21.4, text: '我肚子疼' },
  { t: 24.2, text: '接着讲刚才的故事' },
]

const START = EVENTS[0].t
const program = buildProgram({ durationMin: DURATION_MIN, timeOfDay: TIME_OF_DAY, seed: SEED, startMin: START })
const trip = {
  elapsedMin: 0,
  turnCount: 0,
  storyCount: 0,
  budget: { imagesLeft: 2, turnsLeft: 40, ttsCharsLeft: 9000 },
  covered: [],
  story: null,
  riddle: null,
  riddleHistory: [],
  lastUnclear: false,
  restRemainingMin: 0,
}

function mmss(min) {
  const m = Math.floor(min)
  const s = Math.round((min - m) * 60)
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')
}

function apply(plan, t) {
  if (plan.kind === 'story') {
    if (!plan.params.resume) trip.storyCount += 1
    trip.story = { inProgress: true, chapter: plan.params.chapter, world: plan.params.world }
  }
  if (plan.kind === 'riddle') {
    trip.riddle = { pending: { id: plan.params.riddleId, attempts: 0, atMin: t } }
  } else if (plan.kind === 'riddle.judge') {
    const verdict = plan.params.verdict
    if (verdict === 'wrong') trip.riddle.pending.attempts += 1
    if (verdict === 'correct' || verdict === 'reveal') {
      trip.riddleHistory.push(trip.riddle.pending.id)
      trip.riddle = null
    }
  } else if (trip.riddle) {
    trip.riddle = null // 被别的内容打断/过期，谜语作废
  }
  if (plan.kind === 'draw') trip.budget.imagesLeft = Math.max(0, trip.budget.imagesLeft - 1)
  if (plan.kind === 'sleep') trip.restRemainingMin = 5
  trip.budget.ttsCharsLeft -= plan.cost?.ttsChars || 0
}

const rows = []
let i = 0
let busyUntil = 0
let lastEnd = START
let maxGap = 0
let barges = 0

while (true) {
  const ev = EVENTS[i]
  const slot = nextSlot(program, trip.covered, (trip.lastEndMin ?? -Infinity) + SLOT_COOLDOWN_MIN)
  const slotAt = slot ? slot.atMin : Infinity
  const evAt = ev ? ev.t : Infinity
  if (evAt === Infinity && slotAt === Infinity) break
  const t = Math.min(evAt, slotAt)
  if (t >= DURATION_MIN) break

  const isUtterance = evAt <= slotAt
  const barge = t < busyUntil - 0.05
  if (barge) barges += 1
  if (t - lastEnd > maxGap) maxGap = t - lastEnd

  trip.elapsedMin = t
  let plan
  let input = null
  if (isUtterance) {
    input = ev.text
    if (ev.unclear) trip.lastUnclear = true
    trip.turnCount += 1
    plan = decide({ trip, program, trigger: 'utterance', text: ev.text })
    i += 1
  } else {
    plan = decide({ trip, program, trigger: 'slot', text: '' })
  }

  const end = t + plan.expectMin
  for (const s of program.slots) {
    if (s.atMin < end && !trip.covered.includes(s.id)) trip.covered.push(s.id)
  }
  apply(plan, t)
  trip.lastUnclear = false
  busyUntil = end
  lastEnd = end
  trip.lastEndMin = end

  rows.push({ t, trigger: isUtterance ? '孩子' : '节目单', input: input === null ? '（安静）' : (input || '（没听清）'), plan, barge, end })
}

function width(s) {
  let n = 0
  for (const ch of String(s)) n += /[\u4e00-\u9fa5（）：·]/.test(ch) ? 2 : 1
  return n
}
function pad(s, w) { return String(s) + ' '.repeat(Math.max(0, w - width(s))) }

console.log('')
console.log('奇奇 · 导演影子回放   ' + TIME_OF_DAY + ' / ' + DURATION_MIN + ' 分钟 / 4 岁 / seed ' + SEED)
console.log('节目单   ' + program.slots.map(s => s.atMin + 'm ' + s.kind).join('  →  '))
console.log('')
console.log(pad('时间', 8) + pad('触发', 8) + pad('孩子说了什么', 24) + pad('导演决定', 26) + pad('理由', 18) + '占用')
console.log('─'.repeat(96))
for (const row of rows) {
  console.log(
    pad(mmss(row.t), 8) + pad(row.trigger, 8) + pad(row.input, 24) +
    pad(explain(row.plan) + (row.barge ? ' ↑' : ''), 26) +
    pad(row.plan.reason, 18) + row.plan.expectMin.toFixed(1) + ' min'
  )
}

const counts = {}
for (const row of rows) counts[row.plan.kind] = (counts[row.plan.kind] || 0) + 1
const totalChars = 9000 - trip.budget.ttsCharsLeft
console.log('')
console.log('─'.repeat(96))
console.log('轮次 ' + rows.length + ' ｜ 插话 ' + barges + ' ｜ 最大空档 ' + maxGap.toFixed(1) + ' 分钟 ｜ 生图 ' + (2 - trip.budget.imagesLeft) + ' 张 ｜ TTS 约 ' + totalChars + ' 字')
console.log('分布 ' + Object.entries(counts).map(([k, v]) => k + '×' + v).join('  '))
console.log('故事 第' + (trip.story?.chapter || 0) + '章（' + (trip.story?.world || '-') + '）｜ 谜语解开 ' + trip.riddleHistory.length + ' 个 ｜ 剩余额度 images=' + trip.budget.imagesLeft)
console.log('注：↑ = 孩子在前一段还没说完时插话（打断）')
console.log('')

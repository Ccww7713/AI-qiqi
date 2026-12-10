import test from 'node:test'
import assert from 'node:assert/strict'
import { decide } from '../server/director.js'
import { buildProgram } from '../server/program.js'

const program = buildProgram({ durationMin: 30, timeOfDay: 'morning', seed: 7 })

function tripState(extra = {}) {
  return {
    elapsedMin: 5,
    turnCount: 3,
    storyCount: 1,
    budget: { imagesLeft: 2, ttsCharsLeft: 9000, turnsLeft: 30 },
    covered: [],
    story: null,
    riddle: null,
    riddleHistory: [],
    lastUnclear: false,
    restRemainingMin: 0,
    ...extra,
  }
}

test('安全直达压过一切（包括进行中的谜语）', () => {
  const trip = tripState({ riddle: { pending: { id: 'banana', attempts: 0, atMin: 4 } } })
  const plan = decide({ trip, program, text: '我肚子疼' })
  assert.equal(plan.kind, 'safety')
  assert.equal(plan.params.escalate, true)
})

test('停止不花一轮模型', () => {
  const plan = decide({ trip: tripState(), program, text: '停一下' })
  assert.equal(plan.kind, 'stop')
  assert.equal(plan.cost.ttsChars, 20)
})

test('谜语：猜中才猜中，不提前夸', () => {
  const trip = tripState({ riddle: { pending: { id: 'banana', attempts: 1, atMin: 4 } } })
  assert.equal(decide({ trip, program, text: '是香蕉' }).params.verdict, 'correct')
  assert.equal(decide({ trip, program, text: '是小狗吗' }).params.verdict, 'reveal')
})

test('谜语：第一次猜错给提示，不公布答案', () => {
  const trip = tripState({ riddle: { pending: { id: 'banana', attempts: 0, atMin: 4 } } })
  const plan = decide({ trip, program, text: '是小狗吗' })
  assert.equal(plan.params.verdict, 'wrong')
  assert.ok(plan.params.hint)
})

test('谜语：孩子问别的问题时不判谜（不是所有话都是答案）', () => {
  const trip = tripState({ riddle: { pending: { id: 'banana', attempts: 0, atMin: 4 } } })
  const plan = decide({ trip, program, text: '为什么天会黑呀' })
  assert.equal(plan.kind, 'chat')
  assert.equal(plan.reason, 'child.question')
})

test('谜语进行中，孩子点歌不算猜谜', () => {
  const trip = tripState({ riddle: { pending: { id: 'banana', attempts: 0, atMin: 4 } } })
  const plan = decide({ trip, program, text: '我想听孤勇者' })
  assert.equal(plan.kind, 'song')
  assert.equal(plan.reason, 'child.request')
})

test('谜语进行中，短名词才算猜', () => {
  const trip = tripState({ riddle: { pending: { id: 'banana', attempts: 0, atMin: 4 } } })
  assert.equal(decide({ trip, program, text: '香蕉' }).params.verdict, 'correct')
})

test('谜语：超过 3 分钟自动作废', () => {
  const trip = tripState({ elapsedMin: 9, riddle: { pending: { id: 'banana', attempts: 0, atMin: 4 } } })
  const plan = decide({ trip, program, text: '是小狗吗' })
  assert.notEqual(plan.kind, 'riddle.judge')
})

test('改画走 child.edit，不重新出一张新画', () => {
  const trip = tripState()
  const plan = decide({ trip, program, text: '把恐龙画成红色' })
  assert.equal(plan.kind, 'draw')
  assert.equal(plan.reason, 'child.edit')
  assert.equal(plan.params.edit, true)
})

test('改画也会受额度约束', () => {
  const trip = tripState({ budget: { imagesLeft: 0, ttsCharsLeft: 9000, turnsLeft: 30 } })
  const plan = decide({ trip, program, text: '把恐龙画成红色' })
  assert.equal(plan.reason, 'budget.images')
})

test('画画额度用完就挡下，不硬撑', () => {
  const trip = tripState({ budget: { imagesLeft: 0, ttsCharsLeft: 9000, turnsLeft: 30 } })
  const plan = decide({ trip, program, text: '画一只霸王龙' })
  assert.equal(plan.kind, 'chat')
  assert.equal(plan.reason, 'budget.images')
})

test('换个故事 = 新故事第 1 章；后来呢 = 接着上一章', () => {
  const trip = tripState({ story: { inProgress: true, chapter: 3, world: '森林恐龙' }, storyCount: 1 })
  const cont = decide({ trip, program, text: '后来呢' })
  assert.equal(cont.params.chapter, 4)
  assert.equal(cont.params.resume, true)
  const fresh = decide({ trip, program, text: '换个故事吧' })
  assert.equal(fresh.params.chapter, 1)
  assert.equal(fresh.params.resume, false)
  assert.notEqual(fresh.params.world, '森林恐龙')
})

test('一句话都没说过时，节目单不自作主张开口', () => {
  const trip = tripState({ turnCount: 0, covered: [] })
  const plan = decide({ trip, program, trigger: 'slot', text: '' })
  assert.notEqual(plan.reason, 'program.slot')
})

test('没听清 → 重听，不猜孩子说了什么', () => {
  const trip = tripState({ lastUnclear: true })
  const plan = decide({ trip, program, text: '' })
  assert.equal(plan.kind, 'repair')
})

test('休息中 → 只放安静的', () => {
  const trip = tripState({ restRemainingMin: 3 })
  assert.equal(decide({ trip, program, text: '讲个故事' }).kind, 'rest')
})

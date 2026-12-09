import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProgram, nextSlot, SLOT_COOLDOWN_MIN } from '../server/program.js'

test('30 分钟早高峰：至少 5 段，第一段是故事', () => {
  const p = buildProgram({ durationMin: 30, timeOfDay: 'morning', seed: 7 })
  assert.ok(p.slots.length >= 5, '槽位太少：' + p.slots.length)
  assert.equal(p.slots[0].kind, 'story')
})

test('槽位按时间递增，且不重叠', () => {
  const p = buildProgram({ durationMin: 30, timeOfDay: 'morning', seed: 7 })
  for (let i = 1; i < p.slots.length; i++) {
    assert.ok(p.slots[i].atMin > p.slots[i - 1].atMin)
  }
})

test('同一 seed 结果可复现（回放测试的前提）', () => {
  const a = buildProgram({ durationMin: 30, seed: 7 })
  const b = buildProgram({ durationMin: 30, seed: 7 })
  assert.deepEqual(a.slots, b.slots)
})

test('夜间不出画画', () => {
  const p = buildProgram({ durationMin: 30, timeOfDay: 'night', seed: 7 })
  assert.equal(p.slots.some(s => s.kind === 'draw'), false)
  assert.ok(p.notes.length > 0)
})

test('startMin：排片从第一句话开始算', () => {
  const p = buildProgram({ durationMin: 20, seed: 3, startMin: 4.5 })
  assert.equal(p.slots[0].atMin, 4.5)
})

test('nextSlot 尊重已覆盖与冷却时间', () => {
  const p = buildProgram({ durationMin: 30, seed: 7 })
  const first = nextSlot(p, [])
  assert.equal(first.id, 's1')
  assert.equal(nextSlot(p, ['s1']).id, 's2')
  const after = p.slots[1].atMin + 0.1
  assert.equal(nextSlot(p, [], after).id, 's3')
  assert.equal(typeof SLOT_COOLDOWN_MIN, 'number')
})

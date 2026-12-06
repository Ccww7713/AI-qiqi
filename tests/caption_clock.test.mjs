import test from 'node:test'
import assert from 'node:assert/strict'
import { createCaptionClock } from '../public/caption-clock.js'

function make() {
  const seen = []
  const clock = createCaptionClock({ onCaption: (text) => seen.push(text) })
  return { clock, seen }
}

test('字幕未到点不触发', () => {
  const { clock, seen } = make()
  clock.push(5, '你好')
  clock.tick(4.9)
  assert.deepEqual(seen, [])
  assert.equal(clock.size, 1)
})

test('字幕到点只触发一次', () => {
  const { clock, seen } = make()
  clock.push(5, '你好')
  clock.tick(5)
  assert.deepEqual(seen, ['你好'])
  clock.tick(6)
  assert.deepEqual(seen, ['你好'])
  assert.equal(clock.size, 0)
})

test('同一刻到点的多条按时间顺序出', () => {
  const { clock, seen } = make()
  clock.push(1.2, '第二句')
  clock.push(1.0, '第一句')
  clock.tick(1.3)
  assert.deepEqual(seen, ['第一句', '第二句'])
})

test('clear 之后不再触发', () => {
  const { clock, seen } = make()
  clock.push(2, '别播我')
  clock.clear()
  clock.tick(9)
  assert.deepEqual(seen, [])
  assert.equal(clock.size, 0)
})

test('乱序 push 仍按时间出，nextAt 取最早', () => {
  const { clock, seen } = make()
  clock.push(3, 'C')
  clock.push(1, 'A')
  clock.push(2, 'B')
  assert.equal(clock.nextAt, 1)
  clock.tick(1)
  clock.tick(2)
  clock.tick(3)
  assert.deepEqual(seen, ['A', 'B', 'C'])
})

test('超过 5 秒的旧句直接丢弃，不补播', () => {
  const { clock, seen } = make()
  clock.push(1, '旧句')
  clock.push(9, '新句')
  clock.tick(9)
  assert.deepEqual(seen, ['新句'])
})

test('空文本与非有限时间不入队', () => {
  const { clock } = make()
  clock.push(1, '   ')
  clock.push(Number.NaN, '有效')
  assert.equal(clock.size, 0)
})

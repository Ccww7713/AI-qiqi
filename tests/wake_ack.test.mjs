import test from 'node:test'
import assert from 'node:assert/strict'
import { WAKE_REPLY, WAKE_ACK_DELAY_MS, WAKE_ECHO_WINDOW_MS, stripMarks, isWakeEcho } from '../public/wake-ack.js'

test('唤醒应答就是那四个字', () => {
  assert.equal(WAKE_REPLY, '我在呀。')
  assert.equal(stripMarks(WAKE_REPLY), '我在呀')
})

test('先等一拍再开口，别抢孩子的话', () => {
  assert.ok(WAKE_ACK_DELAY_MS >= 600 && WAKE_ACK_DELAY_MS <= 1500)
})

test('把自己的回声认出来（整句 / 半句 / 带标点）', () => {
  assert.equal(isWakeEcho('我在呀。', 1200), true)
  assert.equal(isWakeEcho('我在呀', 900), true)
  assert.equal(isWakeEcho('我在', 800), true)
  assert.equal(isWakeEcho(' 我 在 呀！', 400), true)
})

test('过了回声窗口就当孩子真的在说话', () => {
  assert.equal(isWakeEcho('我在呀', WAKE_ECHO_WINDOW_MS + 1), false)
  assert.equal(isWakeEcho('我在呀', -1), false)
})

test('孩子说的别的话不能被吞掉', () => {
  assert.equal(isWakeEcho('讲个故事', 500), false)
  assert.equal(isWakeEcho('你好呀', 500), false)
  assert.equal(isWakeEcho('我想听小星星', 500), false)
})

test('空文本 / 单个字 / 坏参数不误判', () => {
  assert.equal(isWakeEcho('', 500), false)
  assert.equal(isWakeEcho(null, 500), false)
  assert.equal(isWakeEcho('我', 500), false)
  assert.equal(isWakeEcho('我在呀', NaN), false)
  assert.equal(isWakeEcho('我在呀', 500, ''), false)
})

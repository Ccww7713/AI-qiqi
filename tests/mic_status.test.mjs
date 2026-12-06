import test from 'node:test'
import assert from 'node:assert/strict'
import { MIC_FLOOR, MIC_STATUSES, resolveMicStatus } from '../public/mic-status.js'

test('四种状态就是这四个值', () => {
  assert.deepEqual(MIC_STATUSES, ['quiet', 'hearing', 'recognizing', 'lost'])
})

test('断网最优先：哪怕在睡觉也先报 lost', () => {
  assert.equal(resolveMicStatus({ online: false, mode: 'listening' }), 'lost')
  assert.equal(resolveMicStatus({ online: false, mode: 'sleeping' }), 'lost')
})

test('孩子说话有能量 → hearing', () => {
  assert.equal(resolveMicStatus({ mode: 'listening', level: 0.05, threshold: 0.02 }), 'hearing')
  assert.equal(resolveMicStatus({ mode: 'followup', level: 0.03, threshold: 0.02 }), 'hearing')
})

test('安静时是 quiet，够不上门限不算在听', () => {
  assert.equal(resolveMicStatus({ mode: 'listening', level: 0.01, threshold: 0.02 }), 'quiet')
  assert.equal(resolveMicStatus({ mode: 'waking', level: 0, threshold: 0.02 }), 'quiet')
})

test('认出字来了 → recognizing 优先于 hearing', () => {
  assert.equal(resolveMicStatus({ mode: 'listening', level: 0.05, threshold: 0.02, partialSeen: true }), 'recognizing')
})

test('睡觉 / 休息 / 奇奇自己在说时，不宣称我在听', () => {
  for (const mode of ['sleeping', 'resting', 'idle', 'speaking', 'thinking']) {
    assert.equal(resolveMicStatus({ mode, level: 0.09, threshold: 0.02 }), 'quiet', mode)
  }
})

test('没有门限时用底噪当门限，坏参数不炸', () => {
  assert.equal(resolveMicStatus({ mode: 'listening', level: MIC_FLOOR + 0.01 }), 'hearing')
  assert.equal(resolveMicStatus({}), 'quiet')
  assert.equal(resolveMicStatus(), 'quiet')
  assert.equal(resolveMicStatus({ mode: 'listening', level: 'x', threshold: 'y' }), 'quiet')
})

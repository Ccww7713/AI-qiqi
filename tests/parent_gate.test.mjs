import test from 'node:test'
import assert from 'node:assert/strict'
import { PARENT_HOLD_MS, UNDO_WINDOW_MS, PARENT_IDLE_CLOSE_MS, isGateOpen, canUndo, shouldAutoClose } from '../public/parent-gate.js'

test('家长入口要按住 3 秒，长按门槛比原来高', () => {
  assert.equal(PARENT_HOLD_MS, 3000)
  assert.ok(PARENT_HOLD_MS > 1200, '不能比原来的 1.2 秒还短')
  assert.equal(isGateOpen(0), false)
  assert.equal(isGateOpen(2999), false)
  assert.equal(isGateOpen(3000), true)
  assert.equal(isGateOpen(4200), true)
})

test('孩子随手一点 / 中途松手不会打开面板', () => {
  assert.equal(isGateOpen(80), false)
  assert.equal(isGateOpen(600), false)
  assert.equal(isGateOpen(1199), false)
})

test('坏参数当没按住处理', () => {
  assert.equal(isGateOpen(NaN), false)
  assert.equal(isGateOpen(undefined), false)
  assert.equal(isGateOpen(-100), false)
})

test('静音后有 5 秒反悔窗口', () => {
  assert.equal(UNDO_WINDOW_MS, 5000)
  assert.equal(canUndo(0), true)
  assert.equal(canUndo(4999), true)
  assert.equal(canUndo(5001), false)
  assert.equal(canUndo(NaN), false)
  assert.equal(canUndo(100, 0), false)
})

test('面板放着不管会自己关', () => {
  assert.equal(PARENT_IDLE_CLOSE_MS, 60000)
  assert.equal(shouldAutoClose(0), false)
  assert.equal(shouldAutoClose(59999), false)
  assert.equal(shouldAutoClose(60000), true)
  assert.equal(shouldAutoClose(NaN), false)
})

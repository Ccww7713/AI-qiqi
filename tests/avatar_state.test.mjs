import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAvatarState, createMouthGate } from '../public/avatar-state.js'

test('avatar state priority: sleep beats everything', () => {
  assert.equal(resolveAvatarState({ sleeping: true, singing: true, thinking: true, speaking: true, listening: true }), 'sleeping')
  assert.equal(resolveAvatarState({ sleeping: true, speaking: true }), 'sleeping')
})

test('avatar state priority: music, thinking, talking, listening, idle', () => {
  assert.equal(resolveAvatarState({ singing: true, thinking: true, speaking: true }), 'singing')
  assert.equal(resolveAvatarState({ thinking: true, speaking: true, listening: true }), 'thinking')
  assert.equal(resolveAvatarState({ speaking: true, listening: true }), 'speaking')
  assert.equal(resolveAvatarState({ listening: true }), 'listening')
  assert.equal(resolveAvatarState({}), 'idle')
  assert.equal(resolveAvatarState(), 'idle')
})

test('mouth gate opens on loud audio and holds for the minimum dwell', () => {
  const gate = createMouthGate()
  assert.equal(gate.update(0.02, 0), false, 'quiet stays closed')
  assert.equal(gate.update(0.4, 10), true, 'loud opens immediately')

  assert.equal(gate.update(0.01, 50), true, 'cannot snap shut inside the hold window')
  assert.equal(gate.update(0.01, 79), true, 'still holding at 69 ms')
  assert.equal(gate.update(0.01, 80), false, 'closes after the 70 ms hold window')
})

test('mouth gate stays closed in the hysteresis band', () => {
  const gate = createMouthGate()
  gate.update(0.4, 0)
  gate.update(0.08, 200)
  assert.equal(gate.open, true, '0.08 is above closeAt, mouth stays open')
  gate.update(0.04, 400)
  assert.equal(gate.open, false, '0.04 drops below closeAt')
  gate.update(0.09, 600)
  assert.equal(gate.open, false, '0.09 is still below openAt')
  gate.update(0.13, 800)
  assert.equal(gate.open, true, '0.13 crosses openAt')
})

test('mouth gate reset closes the mouth', () => {
  const gate = createMouthGate()
  gate.update(0.5, 0)
  assert.equal(gate.open, true)
  gate.reset()
  assert.equal(gate.open, false)
  assert.equal(gate.update(0.5, 10), true, 'usable again after reset')
})

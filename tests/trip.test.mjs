import test from 'node:test'
import assert from 'node:assert/strict'
import { createTrip, ensureProgram, elapsedMin, imagesLeft, coverUntil, nextIdleOffer, tripView, directorTrip } from '../server/trip.js'

test('新行程：默认额度 2 张画，节目单已排', () => {
  const trip = createTrip()
  assert.equal(imagesLeft(trip), 2)
  const program = ensureProgram(trip)
  assert.ok(program.slots.length >= 5)
  assert.equal(program.slots[0].atMin, 0)
})

test('elapsedMin 按开始时间算，可注入时间', () => {
  const trip = createTrip()
  assert.equal(elapsedMin(trip, trip.startedAt + 5 * 60000), 5)
  assert.equal(elapsedMin(trip, trip.startedAt + 90 * 1000), 1.5)
})

test('用掉的图会减额度，但不会变成负数', () => {
  const trip = createTrip()
  trip.imagesUsed = 1
  assert.equal(imagesLeft(trip), 1)
  trip.imagesUsed = 9
  assert.equal(imagesLeft(trip), 0)
})

test('coverUntil 只覆盖已经开始的槽位', () => {
  const trip = createTrip()
  const program = ensureProgram(trip)
  coverUntil(trip, program.slots[1].atMin + 0.1)
  assert.deepEqual(trip.covered, [program.slots[0].id, program.slots[1].id])
  assert.equal(trip.covered.includes(program.slots[2].id), false)
})

test('安静接话：有下一个槽位就报 due，不重复报已覆盖的', () => {
  const trip = createTrip()
  const now = trip.startedAt + 30 * 60000
  const first = nextIdleOffer(trip, now)
  assert.ok(first && first.slot)
  trip.covered.push(first.slot.id)
  const second = nextIdleOffer(trip, now)
  assert.notEqual(second.slot.id, first.slot.id)
})

test('directorTrip 给出导演需要的字段（纯视图，不改 trip）', () => {
  const trip = createTrip()
  trip.imagesUsed = 1
  trip.storyChapter = 2
  const view = directorTrip(trip, trip.startedAt + 60000)
  assert.equal(view.budget.imagesLeft, 1)
  assert.equal(view.elapsedMin, 1)
  assert.equal(view.story.chapter, 2)
  assert.equal(trip.imagesUsed, 1)
})

test('tripView 可快照给验收页', () => {
  const trip = createTrip()
  const view = tripView(trip, trip.startedAt + 2 * 60000)
  assert.equal(view.minutes, 2)
  assert.equal(view.imagesLeft, 2)
  assert.ok(view.nextSlot)
})

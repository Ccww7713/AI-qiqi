import test from 'node:test'
import assert from 'node:assert/strict'
import { SERIES, SERIES_BY_ID, FIXED_SERIES } from '../server/story-scripts.js'

test('六个系列：五个固定 + 一个自创', () => {
  assert.equal(SERIES.length, 6)
  assert.equal(FIXED_SERIES.length, 5)
  assert.equal(SERIES.filter((s) => s.personal).length, 1)
  assert.equal(SERIES_BY_ID.me.personal, true)
  for (const s of SERIES) {
    assert.equal(SERIES_BY_ID[s.id], s)
    assert.ok(s.cover.startsWith('/assets/stories/'))
    assert.ok(s.title)
  }
})

test('每个系列 3 章、每章 3 段、正文够长', () => {
  for (const s of SERIES) {
    assert.equal(s.chapters.length, 3, s.id)
    for (const ch of s.chapters) {
      assert.equal(ch.beats.length, 3, s.id + '/' + ch.title)
      for (const beat of ch.beats) {
        assert.ok(beat.text.length >= 40, s.id + ' 正文太短')
        assert.ok(beat.text.length <= 220, s.id + ' 正文太长')
        assert.ok(beat.scene && beat.scene.length >= 6)
        assert.ok(!beat.text.includes('{option}'))
      }
    }
  }
})

test('第 1、2 段有二选一，第 3 段收尾', () => {
  for (const s of SERIES) {
    for (const ch of s.chapters) {
      assert.ok(ch.beats[0].ask, s.id + ' 第1段缺问题')
      assert.ok(ch.beats[1].ask, s.id + ' 第2段缺问题')
      assert.equal(ch.beats[2].ask, null, s.id + ' 第3段不该有问题')
      for (const beat of [ch.beats[0], ch.beats[1]]) {
        assert.equal(beat.ask.options.length, 2)
        for (const option of beat.ask.options) {
          assert.ok(option.label)
          assert.ok(Array.isArray(option.keywords) && option.keywords.length > 0)
        }
        assert.ok(beat.ask.q.includes('？'))
      }
    }
  }
})

test('{name} 只出现在自创系列', () => {
  for (const s of SERIES) {
    const hasName = JSON.stringify(s).includes('{name}')
    assert.equal(hasName, Boolean(s.personal), s.id)
  }
})

test('id 和章节标题都不为空且不重复', () => {
  const ids = new Set()
  for (const s of SERIES) {
    assert.ok(!ids.has(s.id))
    ids.add(s.id)
    const titles = new Set()
    for (const ch of s.chapters) {
      assert.ok(ch.title)
      assert.ok(!titles.has(ch.title))
      titles.add(ch.title)
    }
  }
})

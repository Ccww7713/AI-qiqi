import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStoryStore } from '../server/story-store.js'

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'qiqi-story-'))
  return { store: createStoryStore(join(dir, 'stories.json')), file: join(dir, 'stories.json') }
}

test('空库：没有进度、没有待答问题', () => {
  const { store } = fresh()
  assert.equal(store.read().current, '')
  assert.equal(store.pending(), null)
  assert.equal(store.awaitingName(), false)
  assert.deepEqual(store.progress('forest-dino'), { chapter: 0, beat: 0, done: false, choices: [] })
})

test('进度读写与合并', () => {
  const { store } = fresh()
  store.setCurrent('ocean')
  store.setProgress('ocean', { chapter: 1, beat: 2 })
  assert.equal(store.read().current, 'ocean')
  assert.equal(store.progress('ocean').chapter, 1)
  assert.equal(store.progress('ocean').beat, 2)

  store.setProgress('ocean', { done: true })
  assert.equal(store.progress('ocean').done, true)
  assert.equal(store.progress('ocean').chapter, 1)
})

test('待答问题与代称状态', () => {
  const { store } = fresh()
  store.setPending({ series: 'ocean', chapter: 0, beat: 0, ask: { q: '？', options: [{ label: 'A' }, { label: 'B' }] } })
  assert.equal(store.pending().ask.options.length, 2)
  store.clearPending()
  assert.equal(store.pending(), null)

  store.setAwaitingName(true)
  assert.equal(store.awaitingName(), true)
  store.setPersonalName('小恐龙')
  assert.equal(store.personalName(), '小恐龙')
  store.setAwaitingName(false)
  assert.equal(store.awaitingName(), false)
})

test('重置一个系列 / 清空全部', () => {
  const { store } = fresh()
  store.setProgress('space', { chapter: 2, beat: 1 })
  store.reset('space')
  assert.deepEqual(store.progress('space'), { chapter: 0, beat: 0, done: false, choices: [] })

  store.setCurrent('space')
  store.setPending({ series: 'space', ask: { options: [{ label: 'A' }] } })
  store.clearAll()
  assert.equal(store.read().current, '')
  assert.equal(store.pending(), null)
})

test('文件坏了不炸，还能继续写', () => {
  const { store, file } = fresh()
  writeFileSync(file, 'not json', 'utf8')
  assert.equal(store.read().current, '')
  store.setProgress('forest-dino', { beat: 1 })
  assert.equal(store.progress('forest-dino').beat, 1)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStore } from '../server/memory-store.js'

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'qiqi-mem-'))
  return { store: createMemoryStore(join(dir, 'local_db.json')), file: join(dir, 'local_db.json') }
}

test('空库：读出来是空的，promptLines 是空数组', () => {
  const { store } = freshStore()
  assert.deepEqual(store.list().facts, [])
  assert.deepEqual(store.list().moments, [])
  assert.deepEqual(store.promptLines(), [])
})

test('写事实：落盘、读回、进 promptLines', () => {
  const { store, file } = freshStore()
  assert.equal(store.saveFact({ factKey: 'child.likes', content: '喜欢：恐龙', importance: 0.8 }), true)
  assert.equal(existsSync(file), true)

  const data = store.list()
  assert.equal(data.facts.length, 1)
  assert.equal(data.facts[0].factKey, 'child.likes')
  assert.equal(data.facts[0].content, '喜欢：恐龙')
  assert.deepEqual(store.promptLines(), ['喜欢：恐龙'])

  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 1)
  assert.equal(onDisk.facts[0].content, '喜欢：恐龙')
})

test('同一个 factKey 覆盖写，不新增', () => {
  const { store } = freshStore()
  store.saveFact({ factKey: 'child.likes', content: '喜欢：恐龙' })
  store.saveFact({ factKey: 'child.likes', content: '喜欢：恐龙、草莓' })
  const facts = store.list().facts
  assert.equal(facts.length, 1)
  assert.equal(facts[0].content, '喜欢：恐龙、草莓')
})

test('promptLines 按重要度排，事件跟在后面', () => {
  const { store } = freshStore()
  store.saveFact({ factKey: 'a', content: '低', importance: 0.2 })
  store.saveFact({ factKey: 'b', content: '高', importance: 0.9 })
  store.saveMoment('今天看到小狗')
  assert.deepEqual(store.promptLines(), ['高', '低', '今天看到小狗'])
})

test('事件只追加、新的在前、最多 50 条', () => {
  const { store } = freshStore()
  store.saveMoment('第一件')
  store.saveMoment('第二件')
  assert.deepEqual(store.list().moments.map((m) => m.content), ['第二件', '第一件'])
  for (let i = 0; i < 60; i += 1) store.saveMoment('事件' + i)
  assert.equal(store.list().moments.length, 50)
  assert.equal(store.list().moments[0].content, '事件59')
})

test('忘记一条 / 清空', () => {
  const { store } = freshStore()
  store.saveFact({ factKey: 'a', content: '甲' })
  store.saveFact({ factKey: 'b', content: '乙' })
  assert.equal(store.forget('a'), true)
  assert.equal(store.forget('a'), false)
  assert.deepEqual(store.list().facts.map((f) => f.factKey), ['b'])

  store.clear()
  assert.deepEqual(store.list(), { version: 1, updatedAt: store.list().updatedAt, facts: [], moments: [] })
})

test('文件坏了不炸，还能继续写', () => {
  const { store, file } = freshStore()
  writeFileSync(file, 'not json at all', 'utf8')
  assert.deepEqual(store.list().facts, [])
  assert.equal(store.saveFact({ factKey: 'a', content: '甲' }), true)
  assert.deepEqual(store.promptLines(), ['甲'])
})

test('空参数直接返回 false，不写文件', () => {
  const { store } = freshStore()
  assert.equal(store.saveFact({}), false)
  assert.equal(store.saveFact({ factKey: 'a' }), false)
  assert.equal(store.saveFact({ content: '没 key' }), false)
  assert.equal(store.saveMoment(''), false)
  assert.equal(store.saveMoment('   '), false)
  assert.deepEqual(store.list().facts, [])
})

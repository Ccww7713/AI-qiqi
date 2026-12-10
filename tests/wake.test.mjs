import test from 'node:test'
import assert from 'node:assert/strict'
import { stripWakePhrase, isWakeOnly } from '../server/wake.js'

test('剥离开头的唤醒词', () => {
  assert.equal(stripWakePhrase('你好奇奇，讲个故事'), '讲个故事')
  assert.equal(stripWakePhrase('奇奇你好，唱首歌吧'), '唱首歌吧')
  assert.equal(stripWakePhrase('嗨奇奇 画只恐龙'), '画只恐龙')
})

test('剥离结尾的唤醒词', () => {
  assert.equal(stripWakePhrase('讲个故事，你好奇奇'), '讲个故事')
})

test('只有唤醒词时返回空串', () => {
  assert.equal(stripWakePhrase('你好奇奇'), '')
  assert.equal(isWakeOnly('你好奇奇'), true)
  assert.equal(isWakeOnly('你好奇奇，讲个故事'), false)
})

test('普通句子不动', () => {
  assert.equal(stripWakePhrase('今天天气真好'), '今天天气真好')
  assert.equal(stripWakePhrase(''), '')
  assert.equal(stripWakePhrase(null), '')
})

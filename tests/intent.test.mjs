import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyIntent, looksLikeGuess } from '../server/intent.js'

const cases = [
  ['讲个故事吧', 'story'],
  ['你好奇奇，讲个故事', 'story'],
  ['后来呢', 'story'],
  ['换个故事吧', 'story'],
  ['唱首歌吧', 'song'],
  ['我想听小星星', 'song'],
  ['猜个谜语', 'riddle'],
  ['画一只霸王龙', 'draw'],
  ['为什么天会黑呀', 'question'],
  ['我肚子疼', 'safety'],
  ['想尿尿', 'safety'],
  ['停一下', 'stop'],
  ['我害怕', 'fear'],
  ['有点困了', 'sleep'],
  ['我想听孤勇者', 'song'],
  ['把恐龙画成红色', 'edit'],
  ['给它加个帽子', 'edit'],
  ['来一首孤勇者吧', 'song'],
  ['我想听故事', 'story'],
  ['嗯嗯', 'chat'],
]

for (const [text, kind] of cases) {
  test('意图：' + text + ' → ' + kind, () => {
    assert.equal(classifyIntent(text).kind, kind)
  })
}

test('后来呢 = 接着讲，换个故事 = 新故事', () => {
  assert.equal(classifyIntent('后来呢').slots.continueStory, true)
  assert.equal(classifyIntent('接着讲').slots.continueStory, true)
  assert.equal(classifyIntent('换个故事吧').slots.continueStory, false)
  assert.equal(classifyIntent('再讲一个').slots.continueStory, false)
})

test('安全优先于点单', () => {
  assert.equal(classifyIntent('讲个故事吧，我肚子疼').kind, 'safety')
})

test('只有像在猜的话才算猜谜', () => {
  assert.equal(looksLikeGuess('是香蕉'), true)
  assert.equal(looksLikeGuess('香蕉'), true)
  assert.equal(looksLikeGuess('我想听孤勇者'), false)
  assert.equal(looksLikeGuess('为什么天会黑呀'), false)
  assert.equal(looksLikeGuess('好呀'), false)
})

test('空输入返回 unknown，不抛错', () => {
  assert.equal(classifyIntent('').kind, 'unknown')
  assert.equal(classifyIntent(null).kind, 'unknown')
})

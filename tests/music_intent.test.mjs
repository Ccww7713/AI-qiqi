import test from 'node:test'
import assert from 'node:assert/strict'
import { hasMusicIntent, musicQueryFromTurn, resolveMusicQuery } from '../server/music-intent.js'

test('想听歌的几种说法都能识别', () => {
  for (const text of ['我想听儿歌', '我想听一首儿歌', '想听歌', '放首歌吧', '来首儿歌', '唱个歌给我听', '给我放点音乐']) {
    assert.equal(hasMusicIntent(text), true, text)
  }
})

test('问句和普通聊天不算想听歌', () => {
  for (const text of ['儿歌是什么', '你好呀', '今天天气怎么样', '你会唱歌吗']) {
    assert.equal(hasMusicIntent(text), false, text)
  }
})

test('从孩子原话里取类型', () => {
  assert.equal(musicQueryFromTurn('我想听儿歌'), '儿歌')
  assert.equal(musicQueryFromTurn('想听摇篮曲'), '摇篮曲')
  assert.equal(musicQueryFromTurn('今天是我生日'), '祝你生日快乐')
  assert.equal(musicQueryFromTurn('你好'), '')
})

test('模型编的英文 query 被换成孩子的类型', () => {
  assert.equal(resolveMusicQuery('happy happy happy', '我想听儿歌'), '儿歌')
  assert.equal(resolveMusicQuery('happy happy happy', '你好呀'), '')
})

test('孩子真说了英文就保留', () => {
  assert.equal(resolveMusicQuery('Happy Birthday', '放 happy birthday'), 'Happy Birthday')
})

test('中文 query 原样保留', () => {
  assert.equal(resolveMusicQuery('小星星', '唱首小星星'), '小星星')
  assert.equal(resolveMusicQuery('', '想听儿歌'), '儿歌')
})

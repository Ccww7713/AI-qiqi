import test from 'node:test'
import assert from 'node:assert/strict'
import { flattenLines } from '../public/memory-bridge.js'

test('拍平 promptLines：去掉小标题和「- 」前缀', () => {
  const lines = [
    '你记得关于这个孩子的事：',
    '- 孩子叫朵朵',
    '- 喜欢：恐龙、草莓',
    '你们之前一起经历过：',
    '- 今天在车上看到一只白色小狗',
  ]
  assert.deepEqual(flattenLines(lines), [
    '孩子叫朵朵',
    '喜欢：恐龙、草莓',
    '今天在车上看到一只白色小狗',
  ])
})

test('拍平后去重、去空、限 16 行', () => {
  const many = Array.from({ length: 25 }, (_, i) => '- 事实' + i)
  assert.equal(flattenLines(many).length, 16)
  assert.deepEqual(flattenLines(['- 喜欢：恐龙', '喜欢：恐龙', '', '   ']), ['喜欢：恐龙'])
})

test('非数组输入返回空数组', () => {
  assert.deepEqual(flattenLines(undefined), [])
  assert.deepEqual(flattenLines('孩子叫朵朵'), [])
  assert.deepEqual(flattenLines({ 0: '- x' }), [])
})

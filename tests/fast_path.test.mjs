import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyFast, stripWakePhrase, isWakeOnly } from '../server/fast-path.js'
import { ensureFastMarker, filterOutput } from '../server/safety.js'

test('快路径只认整句问候，不吞后面的内容', () => {
  assert.equal(classifyFast('你好'), true)
  assert.equal(classifyFast('你好呀！'), true)
  assert.equal(classifyFast('谢谢奇奇'), true)
  assert.equal(classifyFast('再见'), true)
  assert.equal(classifyFast('我有点难过'), true)
  assert.equal(classifyFast('再讲一遍'), true)

  // 多一个字、多一个请求，都不许走快路径
  assert.equal(classifyFast('你好奇奇，奇奇也喜欢你'), false)
  assert.equal(classifyFast('奇奇也喜欢你'), false)
  assert.equal(classifyFast('你好，给我画一只猫'), false)
  assert.equal(classifyFast('谢谢你，再给我讲个故事'), false)
  assert.equal(classifyFast('今天北京天气怎么样'), false)
  assert.equal(classifyFast('画一只小恐龙'), false)
  assert.equal(classifyFast(''), false)
})

test('唤醒词剥离：只剩唤醒词就空串，带内容只留后半句', () => {
  assert.equal(stripWakePhrase('你好奇奇'), '')
  assert.equal(stripWakePhrase('奇奇你好'), '')
  assert.equal(stripWakePhrase('你好奇奇，奇奇也喜欢你'), '奇奇也喜欢你')
  assert.equal(stripWakePhrase('奇奇你好，讲个故事'), '讲个故事')
  assert.equal(stripWakePhrase('讲个故事'), '讲个故事')
  assert.equal(stripWakePhrase('你好'), '你好')
  assert.equal(isWakeOnly('你好奇奇。'), true)
  assert.equal(isWakeOnly('你好奇奇，讲个故事'), false)
  assert.equal(isWakeOnly('奇奇也喜欢你'), false)
})

test('没有正文时不再单独输出「（快速响应）」', () => {
  assert.equal(ensureFastMarker(''), '')
  assert.equal(ensureFastMarker('   '), '')
  assert.equal(ensureFastMarker('（快速响应）'), '')
  assert.equal(ensureFastMarker('你好呀'), '你好呀（快速响应）')
  assert.equal(filterOutput('（快速响应）', { fastPath: true }), '')
  assert.equal(filterOutput('你好呀', { fastPath: true }), '你好呀（快速响应）')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { parseModelIntent, parseStoryOption, parseImageEdit } from '../server/intent-llm.js'

test('模型意图：正常 JSON 能解析', () => {
  const r = parseModelIntent('{"intent":"song","guess":"","confidence":0.92}')
  assert.equal(r.kind, 'song')
  assert.equal(r.confidence, 0.92)
})

test('模型意图：带代码围栏也能解析', () => {
  const r = parseModelIntent('好的：\n\`\`\`json\n{"intent":"guess","guess":"香蕉"}\n\`\`\`')
  assert.equal(r.kind, 'guess')
  assert.equal(r.guess, '香蕉')
})

test('模型意图：未知意图或坏 JSON 返回 null', () => {
  assert.equal(parseModelIntent('{"intent":"dance"}'), null)
  assert.equal(parseModelIntent('我觉得是歌'), null)
  assert.equal(parseModelIntent(''), null)
  assert.equal(parseModelIntent(null), null)
})

test('故事答题：只接受选项里的答案', () => {
  const labels = ['流星', '宇航员小狗']
  assert.equal(parseStoryOption('{"option":"流星"}', labels).option, '流星')
  assert.equal(parseStoryOption('{"option":"月亮"}', labels), null)
})

test('改画：提示词太短或空都拒绝', () => {
  assert.equal(parseImageEdit('{"prompt":"红色的恐龙"}').prompt, '红色的恐龙')
  assert.equal(parseImageEdit('{"prompt":""}'), null)
  assert.equal(parseImageEdit('不知道'), null)
})

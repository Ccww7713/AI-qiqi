import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FACT_KEYS, isSensitive, cleanValue, splitValues,
  detectFacts, detectMoment, mergeValues, factContent,
  planFactWrites, seedMergeIndex,
} from '../public/memory-rules.js'

test('喜欢：单个和多个都能拆出来', () => {
  const one = detectFacts('我喜欢恐龙')
  assert.equal(one.length, 1)
  assert.equal(one[0].key, FACT_KEYS.likes)
  assert.deepEqual(one[0].values, ['恐龙'])

  const many = detectFacts('我最喜欢恐龙和草莓、蓝色')
  assert.deepEqual(many[0].values, ['恐龙', '草莓', '蓝色'])
})

test('否定优先：不喜欢 / 讨厌不能被当成喜欢', () => {
  const dislike = detectFacts('我不喜欢打雷')
  assert.deepEqual(dislike.map((f) => f.key), [FACT_KEYS.dislikes])
  assert.deepEqual(dislike[0].values, ['打雷'])

  const hate = detectFacts('我讨厌下雨')
  assert.deepEqual(hate[0].values, ['下雨'])
})

test('害怕 / 名字 / 年龄', () => {
  assert.deepEqual(detectFacts('我怕黑')[0].values, ['黑'])
  assert.deepEqual(detectFacts('我有点害怕打雷')[0].values, ['打雷'])

  const name = detectFacts('叫我小恐龙')
  assert.equal(name[0].key, FACT_KEYS.name)
  assert.deepEqual(name[0].values, ['小恐龙'])

  const realName = detectFacts('我的名字是朵朵')
  assert.deepEqual(realName[0].values, ['朵朵'])

  const age = detectFacts('我今年5岁')
  assert.equal(age[0].key, FACT_KEYS.age)
  assert.deepEqual(age[0].values, ['5'])
})

test('敏感信息不进记忆', () => {
  assert.equal(isSensitive('我住在阳光小区'), true)
  assert.equal(isSensitive('我在第一小学'), true)
  assert.equal(isSensitive('13912345678'), true)
  assert.equal(isSensitive('我喜欢恐龙'), false)

  // 地址出现在喜欢的内容里也要被过滤
  assert.deepEqual(detectFacts('我喜欢住在阳光小区')[0]?.values ?? [], [])
})

test('事件流水：带时间词且够长才记', () => {
  assert.equal(detectMoment('今天在车上看到一只白色小狗'), '今天在车上看到一只白色小狗')
  assert.equal(detectMoment('刚才我吃了一个苹果'), '刚才我吃了一个苹果')
  assert.equal(detectMoment('我喜欢恐龙'), null)
  assert.equal(detectMoment('好'), null)
  assert.equal(detectMoment('我住在今天小区'), null)
})

test('合并去重并按上限保留最近的', () => {
  assert.deepEqual(mergeValues(['恐龙'], ['恐龙', '草莓']), ['恐龙', '草莓'])
  assert.deepEqual(mergeValues(undefined, ['恐龙']), ['恐龙'])
  const many = mergeValues(['a', 'b', 'c'], ['d', 'e', 'f', 'g'], 6)
  assert.deepEqual(many, ['b', 'c', 'd', 'e', 'f', 'g'])
})

test('生成给孩子看的记忆行', () => {
  assert.equal(factContent(FACT_KEYS.name, ['朵朵']), '孩子叫朵朵')
  assert.equal(factContent(FACT_KEYS.age, ['5']), '孩子5岁')
  assert.equal(factContent(FACT_KEYS.likes, ['恐龙', '草莓']), '喜欢：恐龙、草莓')
  assert.equal(factContent(FACT_KEYS.dislikes, ['打雷']), '不喜欢：打雷')
  assert.equal(factContent(FACT_KEYS.fears, ['黑']), '害怕：黑')
  assert.equal(factContent(FACT_KEYS.likes, []), '')
})

test('疑问句和别人的喜好都不记', () => {
  assert.deepEqual(detectFacts('你还记得我最喜欢什么吗？'), [])
  assert.deepEqual(detectFacts('我喜欢什么呀'), [])
  assert.deepEqual(detectFacts('妈妈喜欢草莓'), [])
  assert.deepEqual(detectFacts('老师说她怕猫'), [])
  // 陈述句照常记
  assert.deepEqual(detectFacts('我喜欢恐龙')[0].values, ['恐龙'])
})

test('这一轮要写什么：合并旧值、相同内容不重复写、一轮最多两条', () => {
  const first = planFactWrites('我喜欢恐龙和草莓', {}, {})
  assert.deepEqual(first.writes.map((w) => w.content), ['喜欢：恐龙、草莓'])

  const again = planFactWrites('我喜欢恐龙和草莓', first.merge, first.last)
  assert.deepEqual(again.writes, [])

  const added = planFactWrites('我喜欢蓝色', first.merge, first.last)
  assert.deepEqual(added.writes.map((w) => w.content), ['喜欢：恐龙、草莓、蓝色'])

  const two = planFactWrites('我不喜欢打雷，我喜欢恐龙', {}, {})
  assert.equal(two.writes.length, 2)
  assert.deepEqual(two.writes.map((w) => w.key), [FACT_KEYS.dislikes, FACT_KEYS.likes])
})

test('从云端记忆行恢复列表（首启不丢旧喜好）', () => {
  assert.deepEqual(seedMergeIndex(['孩子叫朵朵', '喜欢：恐龙、草莓', '不喜欢：打雷']), {
    [FACT_KEYS.likes]: ['恐龙', '草莓'],
    [FACT_KEYS.dislikes]: ['打雷'],
  })
  assert.deepEqual(seedMergeIndex(['你们之前一起经历过：', '- 今天看到小狗']), {})
  assert.deepEqual(seedMergeIndex(null), {})
})

test('脏输入不炸', () => {
  assert.deepEqual(detectFacts(''), [])
  assert.deepEqual(detectFacts(null), [])
  assert.equal(detectMoment(undefined), null)
  assert.deepEqual(splitValues('  、  '), [])
  assert.equal(cleanValue('恐龙呀。'), '恐龙')
  assert.equal(cleanValue('x').length, 1)
  assert.equal(cleanValue('恐'.repeat(50)).length, 20)
  assert.equal(cleanValue('啊'.repeat(50)), '')
})

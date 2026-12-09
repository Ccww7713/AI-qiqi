import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStoryStore } from '../server/story-store.js'
import { createMemoryStore } from '../server/memory-store.js'
import { tellStory, planStoryTurn, matchChoice, decideStoryAction, cleanName } from '../server/story.js'

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'qiqi-storyflow-'))
  return {
    store: createStoryStore(join(dir, 'stories.json')),
    memory: createMemoryStore(join(dir, 'local_db.json')),
  }
}

const say = (ctx, text) => tellStory({ text, store: ctx.store, memory: ctx.memory })

test('第一次讲故事：整段正文 + 二选一', () => {
  const ctx = fresh()
  const r = say(ctx, '讲个故事')
  assert.equal(r.ok, true)
  assert.equal(r.series, '森林恐龙')
  assert.equal(r.chapter, 1)
  assert.equal(r.beat, 1)
  assert.ok(r.text.length > 60)
  assert.equal(r.ask.options.length, 2)
  assert.ok(r.image.includes('/assets/stories/'))
  assert.equal(r.finished, false)
})

test('回答选项：接着下一段，开头复述选择', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const r = say(ctx, '小花路')
  assert.equal(r.beat, 2)
  assert.ok(r.text.startsWith('你说左边的小花路呀。'))
  assert.deepEqual(ctx.store.progress('forest-dino').choices, [{ chapter: 0, beat: 0, option: '左边的小花路' }])
})

test('答非所问：不推进，只追问', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const before = ctx.store.progress('forest-dino')
  const r = say(ctx, '我想吃苹果')
  assert.equal(r.reask, true)
  assert.equal(r.ask.options.length, 2)
  assert.deepEqual(ctx.store.progress('forest-dino'), before)
})

test('不想回答可以说“接着讲”，直接往下', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const r = say(ctx, '接着讲')
  assert.equal(r.beat, 2)
  assert.ok(!r.text.startsWith('你说'))
})

test('一章三段讲完，进入下一章', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  say(ctx, '小花路')
  say(ctx, '木桥')
  const r = say(ctx, '接着讲')
  assert.equal(r.chapter, 2)
  assert.equal(r.beat, 1)
  assert.equal(r.chapterTitle, '新朋友是只小刺猬')
})

test('整个系列讲完 → finished', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  say(ctx, '小花路')
  say(ctx, '木桥')
  say(ctx, '接着讲')
  say(ctx, '推车')
  say(ctx, '蘑菇')
  say(ctx, '接着讲')
  say(ctx, '树洞')
  say(ctx, '雨停了')
  const r = say(ctx, '接着讲')
  assert.equal(r.finished, true)
  assert.match(r.text, /讲完/)
})

test('“换个故事”换到下一个系列', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const r = say(ctx, '换个故事')
  assert.equal(r.series, '海底世界')
  assert.equal(r.chapter, 1)
})

test('自创故事：先要代称，再用代称开讲', () => {
  const ctx = fresh()
  const ask = say(ctx, '讲一个我和奇奇的故事')
  assert.equal(ask.needName, true)
  assert.match(ask.text, /名字/)

  const r = say(ctx, '小恐龙')
  assert.equal(r.series, '我和奇奇')
  assert.ok(r.text.includes('小恐龙'))
  assert.ok(!r.text.includes('{name}'))
  assert.equal(ctx.store.personalName(), '小恐龙')
  const fact = ctx.memory.list().facts.find((row) => row.factKey === 'child.nickname')
  assert.ok(fact)
  assert.match(fact.content, /小恐龙/)
})

test('代称不合格会重问', () => {
  const ctx = fresh()
  say(ctx, '讲一个我和奇奇的故事')
  const r = say(ctx, '12345')
  assert.equal(r.needName, true)
  assert.equal(ctx.store.awaitingName(), true)
})

test('故事正文的问题带选项名，不出现 undefined', () => {
  const ctx = fresh()
  const r = say(ctx, '讲个故事')
  assert.ok(r.say.includes('左边的小花路'))
  assert.ok(r.say.includes('右边的小石头路'))
  assert.ok(!r.say.includes('undefined'))
})

test('孩子说“不知道”：直接帮他选，故事继续', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const r = say(ctx, '不知道')
  assert.equal(r.beat, 2)
  assert.ok(r.text.includes('奇奇帮你选'))
  assert.equal(ctx.store.progress('forest-dino').choices.length, 1)
  assert.equal(ctx.store.progress('forest-dino').beat, 2)
})

test('第一次答错给台阶，第二次自动帮他选', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const first = say(ctx, '大象')
  assert.equal(first.reask, true)
  assert.equal(ctx.store.progress('forest-dino').beat, 1)
  assert.equal(ctx.store.pending().attempts, 1)

  const second = say(ctx, '长颈鹿')
  assert.equal(second.beat, 2)
  assert.ok(second.text.includes('奇奇帮你选'))
})

test('系列讲完主动提议自创故事', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  say(ctx, '小花路')
  say(ctx, '木桥')
  say(ctx, '接着讲')
  say(ctx, '推车')
  say(ctx, '蘑菇')
  say(ctx, '接着讲')
  say(ctx, '树洞')
  say(ctx, '雨停了')
  const r = say(ctx, '接着讲')
  assert.equal(r.offer, true)
  assert.deepEqual(r.ask.options, ['好呀', '再换一个'])
  assert.ok(r.say.includes('好呀'))
})

test('连着换两个故事都不喜欢，主动提议自创', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const first = say(ctx, '换个故事')
  assert.equal(first.series, '海底世界')
  const second = say(ctx, '换个故事')
  assert.equal(second.offer, true)
  assert.deepEqual(second.ask.options, ['好呀', '再换一个'])
})

test('提议后说“好呀”进入自创；说“再换一个”换系列', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  say(ctx, '换个故事')
  say(ctx, '换个故事')
  const accept = say(ctx, '好呀')
  assert.equal(accept.needName, true)

  const ctx2 = fresh()
  say(ctx2, '讲个故事')
  say(ctx2, '换个故事')
  say(ctx2, '换个故事')
  const decline = say(ctx2, '再换一个')
  assert.equal(decline.series, '太空')
  assert.equal(decline.offer, undefined)
})

test('确定性故事轮：只接管故事，不抢别的', () => {
  const ctx = fresh()
  assert.equal(planStoryTurn('今天天气怎么样', ctx), null)
  const start = planStoryTurn('讲个故事', ctx)
  assert.equal(start.series, '森林恐龙')
  assert.equal(start.ask.options.length, 2)
  const answer = planStoryTurn('小花路', ctx)
  assert.equal(answer.beat, 2)
  assert.equal(planStoryTurn('我想听歌', ctx), null)
  const restart = planStoryTurn('换个故事', ctx)
  assert.equal(restart.series, '海底世界')
})

test('工具函数：选选项、判定动作、清洗代称', () => {
  const ask = { q: '？', options: [{ label: '一颗松果', keywords: ['松果'] }, { label: '一颗星星', keywords: ['星星'] }] }
  assert.equal(matchChoice('松果', ask), '一颗松果')
  assert.equal(matchChoice('我猜是星星', ask), '一颗星星')
  assert.equal(matchChoice('月亮', ask), null)
  assert.equal(matchChoice('', ask), null)

  assert.equal(decideStoryAction('换个故事', {}).type, 'restart')
  assert.equal(decideStoryAction('我和奇奇', {}).type, 'personal')
  assert.equal(decideStoryAction('', { current: 'ocean' }).type, 'continue')
  assert.equal(decideStoryAction('苹果', { pending: { ask } }).type, 'reask')
  assert.equal(decideStoryAction('星星', { pending: { ask } }).type, 'answer')

  assert.equal(cleanName('我叫小恐龙'), '小恐龙')
  assert.equal(cleanName('小恐龙！'), '小恐龙')
  assert.equal(cleanName('12345'), '')
  assert.equal(cleanName('这个太长了根本不像名字'), '')
})

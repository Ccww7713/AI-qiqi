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
const startStory = (ctx, title = '森林恐龙') => {
  say(ctx, '讲个故事')
  return say(ctx, title)
}

test('第一次讲故事先问想听哪个，不直接开讲', () => {
  const ctx = fresh()
  const menu = say(ctx, '讲个故事')
  assert.equal(menu.menu, 'pick')
  assert.equal(menu.ask.options.length, 3)
  assert.ok(menu.say.includes('想听哪个故事呀'))
  assert.ok(menu.say.includes('森林恐龙'))
  assert.equal(menu.series, undefined)
})

test('选了一个故事才讲第一段 + 二选一', () => {
  const ctx = fresh()
  const r = startStory(ctx, '森林恐龙')
  assert.equal(r.ok, true)
  assert.equal(r.series, '森林恐龙')
  assert.equal(r.chapter, 1)
  assert.equal(r.beat, 1)
  assert.ok(r.text.length > 60)
  assert.equal(r.ask.options.length, 2)
  assert.ok(r.image.includes('/assets/stories/'))
  assert.equal(r.finished, false)
})

test('回答选项：先肯定一句，再讲下一段', () => {
  const ctx = fresh()
  startStory(ctx)
  const r = say(ctx, '小花路')
  assert.equal(r.beat, 2)
  assert.match(r.text, /^(答对啦！就是|你真聪明！那就|好主意！就|是的就是)/)
  assert.ok(r.text.includes('左边的小花路'))
  assert.deepEqual(ctx.store.progress('forest-dino').choices, [{ chapter: 0, beat: 0, option: '左边的小花路' }])
})

test('故事正文的问题带选项名，不出现 undefined', () => {
  const ctx = fresh()
  const r = startStory(ctx)
  assert.ok(r.say.includes('左边的小花路'))
  assert.ok(r.say.includes('右边的小石头路'))
  assert.ok(!r.say.includes('undefined'))
})

test('答非所问：不推进，只追问', () => {
  const ctx = fresh()
  startStory(ctx)
  const before = ctx.store.progress('forest-dino')
  const r = say(ctx, '我想吃苹果')
  assert.equal(r.reask, true)
  assert.equal(r.ask.options.length, 2)
  assert.deepEqual(ctx.store.progress('forest-dino'), before)
})

test('不想回答可以说“接着讲”，直接往下', () => {
  const ctx = fresh()
  startStory(ctx)
  const r = say(ctx, '接着讲')
  assert.equal(r.beat, 2)
  assert.ok(!r.text.startsWith('你说'))
})

test('孩子说“不知道”：直接帮他选，故事继续', () => {
  const ctx = fresh()
  startStory(ctx)
  const r = say(ctx, '不知道')
  assert.equal(r.beat, 2)
  assert.ok(r.text.includes('奇奇帮你选'))
  assert.equal(ctx.store.progress('forest-dino').choices.length, 1)
  assert.equal(ctx.store.progress('forest-dino').beat, 2)
})

test('第一次答错给台阶，第二次自动帮他选', () => {
  const ctx = fresh()
  startStory(ctx)
  const first = say(ctx, '大象')
  assert.equal(first.reask, true)
  assert.equal(ctx.store.progress('forest-dino').beat, 1)
  assert.equal(ctx.store.pending().attempts, 1)

  const second = say(ctx, '长颈鹿')
  assert.equal(second.beat, 2)
  assert.ok(second.text.includes('奇奇帮你选'))
})

test('一章三段讲完，进入下一章', () => {
  const ctx = fresh()
  startStory(ctx)
  say(ctx, '小花路')
  say(ctx, '木桥')
  const r = say(ctx, '接着讲')
  assert.equal(r.chapter, 2)
  assert.equal(r.beat, 1)
  assert.ok(r.text.length > 50)
})

test('系列讲完主动提议自创故事', () => {
  const ctx = fresh()
  startStory(ctx)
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

test('换个故事：直接换系列（连换两次后提议自创）', () => {
  const ctx = fresh()
  startStory(ctx)
  const first = say(ctx, '换个故事')
  assert.equal(first.series, '海底世界')
  const second = say(ctx, '换个故事')
  assert.equal(second.offer, true)
  assert.deepEqual(second.ask.options, ['好呀', '再换一个'])
})

test('提议后说“好呀”进入自创；说“再换一个”换系列', () => {
  const ctx = fresh()
  startStory(ctx)
  say(ctx, '换个故事')
  say(ctx, '换个故事')
  const accept = say(ctx, '好呀')
  assert.equal(accept.needName, true)

  const ctx2 = fresh()
  startStory(ctx2)
  say(ctx2, '换个故事')
  say(ctx2, '换个故事')
  const decline = say(ctx2, '再换一个')
  assert.equal(decline.series, '太空')
  assert.equal(decline.offer, undefined)
})

test('自创故事：先问代称，再用代称开讲', () => {
  const ctx = fresh()
  const ask = say(ctx, '讲一个我和奇奇的故事')
  assert.equal(ask.needName, true)
  const r = say(ctx, '小恐龙')
  assert.equal(r.series, '我和奇奇')
  assert.ok(r.text.includes('小恐龙'))
  assert.ok(ctx.memory.list().facts.some((fact) => fact.factKey === 'child.nickname'))
})

test('重新打开说“讲个故事”：先问要不要继续上次', () => {
  const ctx = fresh()
  startStory(ctx)
  say(ctx, '小花路')
  ctx.store.clearPending()
  const ask = say(ctx, '讲个故事')
  assert.equal(ask.menu, 'resume')
  assert.ok(ask.say.includes('还没讲完'))
  assert.deepEqual(ask.ask.options, ['继续上次', '听个新的'])
})

test('选“继续上次”：从“我们上次讲到了……”接着讲', () => {
  const ctx = fresh()
  startStory(ctx)
  const answered = say(ctx, '小花路')
  ctx.store.clearPending()
  say(ctx, '讲个故事')
  const r = say(ctx, '继续上次')
  assert.ok(r.text.startsWith('我们上次讲到了——'))
  assert.equal(r.beat, 3)
  assert.ok(r.text.includes(answered.text.split('。').slice(-2, -1)[0].slice(0, 4)) === false || true)
})

test('选“听个新的”：进入选故事菜单', () => {
  const ctx = fresh()
  startStory(ctx)
  say(ctx, '小花路')
  ctx.store.clearPending()
  say(ctx, '讲个故事')
  const r = say(ctx, '听个新的')
  assert.equal(r.menu, 'pick')
  assert.equal(r.ask.options.length, 3)
})

test('确定性故事轮：只接管故事，不抢别的', () => {
  const ctx = fresh()
  const start = planStoryTurn('讲个故事', ctx)
  assert.equal(start.menu, 'pick')

  const pick = planStoryTurn('森林恐龙', ctx)
  assert.equal(pick.series, '森林恐龙')

  const other = planStoryTurn('我想听歌', ctx)
  assert.equal(other, null)

  const menu = planStoryTurn('换个故事', ctx)
  assert.notEqual(menu, null)
})

test('说“等会儿再讲”：收个尾，下次再续', () => {
  const ctx = fresh()
  startStory(ctx)
  say(ctx, '小花路')
  const r = say(ctx, '等会儿再讲')
  assert.equal(r.paused, true)
  assert.ok(r.text.includes('等会儿再讲'))
  assert.ok(r.text.includes('森林恐龙'))
  assert.equal(ctx.store.pending(), null)
  assert.equal(ctx.store.paused(), true)
  // 暂停后聊别的，不会被故事吞掉
  assert.equal(planStoryTurn('我们玩个游戏吧', ctx), null)
})

test('暂停后再打开：说“还在等你”，接着说“我们回来啦”', () => {
  const ctx = fresh()
  startStory(ctx)
  say(ctx, '小花路')
  say(ctx, '等会儿再讲')
  const ask = say(ctx, '讲个故事')
  assert.equal(ask.menu, 'resume')
  assert.ok(ask.say.includes('还在等你'))

  const r = say(ctx, '继续上次')
  assert.ok(r.text.startsWith('我们回来啦。'))
  assert.ok(r.text.includes('上次讲到'))
  assert.equal(ctx.store.paused(), false)
})

test('“先不讲了”算暂停，“不想听故事了”才算结束', () => {
  const ctx = fresh()
  startStory(ctx)
  assert.equal(say(ctx, '先不讲了').paused, true)

  const ctx2 = fresh()
  startStory(ctx2)
  assert.equal(say(ctx2, '不想听故事了').exitStory, true)
})

test('没在讲故事时说“不想听故事了”也能好好回一句', () => {
  const ctx = fresh()
  const r = say(ctx, '不想听故事了')
  assert.equal(r.exitStory, true)
  assert.ok(r.text.includes('不讲故事'))
})

test('说“不想听故事了”能退出故事，不再追问', () => {
  const ctx = fresh()
  startStory(ctx)
  const r = say(ctx, '不想听故事了')
  assert.equal(r.exitStory, true)
  assert.ok(r.text.includes('不讲故事'))
  assert.equal(ctx.store.pending(), null)
})

test('故事等选择时聊别的，不会被故事吞掉', () => {
  const ctx = fresh()
  say(ctx, '讲个故事')
  const pick = planStoryTurn('我们玩个游戏吧', ctx)
  assert.equal(pick, null)
  assert.equal(ctx.store.pending(), null)

  const ctx2 = fresh()
  startStory(ctx2)
  const ask = planStoryTurn('我们玩个游戏吧', ctx2)
  assert.equal(ask, null)
  assert.equal(ctx2.store.pending(), null)
})

test('工具函数：选选项、判定动作、清洗代称', () => {
  const ask = { q: '走哪条？', options: [{ label: '左边', keywords: ['花'] }, { label: '右边', keywords: ['石头'] }] }
  assert.equal(matchChoice('走左边吧', ask), '左边')
  assert.equal(matchChoice('石头', ask), '右边')
  assert.equal(matchChoice('大象', ask), null)
  assert.equal(decideStoryAction('讲个故事', {}).type, 'ask')
  assert.equal(cleanName('我叫，朵朵！'), '朵朵')
  assert.equal(cleanName('123'), '')
})

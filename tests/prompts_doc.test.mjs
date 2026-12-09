import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SAFETY, PERSONA, RULES, STORY, FORMAT, TOOLS, EXAMPLES, FAST_RULES, buildSystemPrompt, buildFastPrompt } from '../server/prompts.js'

const doc = readFileSync(new URL('../PROMPTS.md', import.meta.url), 'utf8')

test('PROMPTS.md 与 prompts.js 逐字一致（八个段落）', () => {
  const sections = { SAFETY, PERSONA, RULES, STORY, FORMAT, TOOLS, EXAMPLES, FAST_RULES }
  for (const [name, text] of Object.entries(sections)) {
    assert.ok(doc.includes(text), name + ' 段落和代码对不上：改完 prompts.js 要同步 PROMPTS.md')
  }
})

test('年龄行和快路径段落在文档里', () => {
  assert.ok(doc.includes('【当前孩子的年龄】3–5 岁。'))
  assert.ok(doc.includes('【本轮是快路径】'))
  assert.ok(doc.includes('不要提及工具、系统、模型、供应商。'))
})

test('文档覆盖了当前工具契约的关键点', () => {
  assert.ok(doc.includes('play_music'))
  assert.ok(doc.includes('query'))
  assert.ok(doc.includes('12 秒'))
  assert.ok(doc.includes('simulated:true'))
  assert.ok(doc.includes('degraded:true'))
})

test('主系统提示 = 六段 + 年龄行，且顺序固定', () => {
  const sys = buildSystemPrompt('3-5')
  const order = [SAFETY, PERSONA, RULES, STORY, FORMAT, TOOLS, EXAMPLES, FAST_RULES].map((text) => sys.indexOf(text))
  order.forEach((at, i) => assert.ok(at >= 0, '第 ' + (i + 1) + ' 段没进系统提示'))
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i] > order[i - 1], '段落顺序被改了')
  }
  assert.ok(sys.includes('【当前孩子的年龄】3–5 岁。'))
})

test('快路径不带工具清单和示例，但保留安全块', () => {
  const fast = buildFastPrompt('6-8')
  assert.ok(!fast.includes('【工具清单】'))
  assert.ok(!fast.includes('【多轮对话示例】'))
  assert.ok(fast.includes(SAFETY))
  assert.ok(fast.includes('【当前孩子的年龄】6–8 岁。'))
})

test('工具描述用的是五段式，且带多轮示例', () => {
  const sys = buildSystemPrompt('3-5')
  for (const tool of ['draw_image', 'make_video', 'web_search', 'play_music', 'tell_story', 'car_setting', 'contact_parent']) {
    assert.ok(sys.includes('【工具名称】' + tool), tool + ' 缺少【工具名称】')
  }
  assert.ok((sys.match(/【入参要求】/g) || []).length >= 10)
  assert.ok(sys.includes('【多轮对话示例】'))
  assert.ok(sys.includes('示例三 · 猜谜'))
  assert.ok(sys.includes('示例六 · 讲故事'))
  assert.ok(sys.includes('不要为了展示工具而调工具'))
})

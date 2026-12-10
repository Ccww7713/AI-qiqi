import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SAFETY, PERSONA, RULES, STORY, FORMAT, TOOLS, EXAMPLES, buildSystemPrompt } from '../server/prompts.js'

// Git 在 Windows 上会把文档 checkout 成 CRLF，而代码里的段落用 LF 拼接。
// 比较前统一成 LF，避免「内容没变、测试却红」。
const doc = readFileSync(new URL('../PROMPTS.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('PROMPTS.md 与 prompts.js 逐字一致（七个段落）', () => {
  const sections = { SAFETY, PERSONA, RULES, STORY, FORMAT, TOOLS, EXAMPLES }
  for (const [name, text] of Object.entries(sections)) {
    assert.ok(doc.includes(text), name + ' 段落和代码对不上：改完 prompts.js 要同步 PROMPTS.md')
  }
})

test('年龄行在文档里，快路径已经移除', () => {
  assert.ok(doc.includes('【当前孩子的年龄】3–5 岁。'))
  assert.ok(!doc.includes('【本轮是快路径】'))
})

test('文档覆盖了工具契约的关键点', () => {
  for (const key of ['play_music', 'draw_image', 'make_video', 'web_search', 'tell_story', 'simulated:true', 'degraded:true']) {
    assert.ok(doc.includes(key), '文档缺少 ' + key)
  }
  assert.ok(doc.includes('12 秒'))
})

test('主系统提示 = 七段 + 年龄行，且顺序固定', () => {
  const sys = buildSystemPrompt('3-5')
  const order = [SAFETY, PERSONA, RULES, STORY, FORMAT, TOOLS, EXAMPLES].map((text) => sys.indexOf(text))
  order.forEach((at, i) => assert.ok(at >= 0, '第 ' + (i + 1) + ' 段没进系统提示'))
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i] > order[i - 1], '段落顺序被改了')
  }
  assert.ok(sys.includes('【当前孩子的年龄】3–5 岁。'))
})

test('工具描述五段式，示例覆盖八组多轮', () => {
  const sys = buildSystemPrompt('3-5')
  for (const tool of ['draw_image', 'make_video', 'web_search', 'play_music', 'tell_story', 'car_setting', 'contact_parent']) {
    assert.ok(sys.includes('【工具名称】' + tool), tool + ' 缺少【工具名称】')
  }
  assert.ok((sys.match(/【入参要求】/g) || []).length >= 10)
  const groups = (sys.match(/示例[一二三四五六七八] ·/g) || []).length
  assert.ok(groups >= 8, '示例组数不足：' + groups)
  assert.ok(sys.includes('示例四 · 猜谜'))
  assert.ok(sys.includes('示例七 · 讲故事'))
  assert.ok(sys.includes('不要为了展示工具而调工具'))
})

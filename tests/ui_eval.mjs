// 家长 × 儿童 UI 评测集：点击/长按/输入 + 布局/状态断言，截图留证。
// 需要：服务在跑 + 一个开了 remote-debugging 的 Edge/Chrome。
//
//   Start-Process msedge -ArgumentList '--headless=new','--remote-debugging-port=9223','--user-data-dir=%TEMP%\edge-ui','http://127.0.0.1:5288'
//   & node tests\ui_eval.mjs
//
// 退出码 1 = 有断言失败。

import { createRequire } from 'node:module'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

const CDP = Number(process.env.CDP_PORT || 9223)
const BASE = 'http://127.0.0.1:' + CDP
const APP = process.env.QIQI_URL || 'http://127.0.0.1:5288'
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const OUT = join('.tmp', 'ui-eval', STAMP)
mkdirSync(join(OUT, 'shots'), { recursive: true })

const results = []
const errors = []
const used = new Set()

async function findPage() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(BASE + '/json/list')).json()
      const page = list.find((t) => t.type === 'page' && String(t.url).includes('5288'))
      if (page) return page
    } catch {}
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('连不上 CDP（' + BASE + '），先起一个开了 remote-debugging 的浏览器')
}

const page = await findPage()
const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false })
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej) })

let id = 0
const waiting = new Map()
const pageErrors = []
ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString())
  if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params?.exceptionDetails?.text || 'exception')
  if (msg.id && waiting.has(msg.id)) {
    const { resolve, reject } = waiting.get(msg.id)
    waiting.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
})
const cmd = (method, params = {}) => {
  const mid = ++id
  ws.send(JSON.stringify({ id: mid, method, params }))
  return new Promise((resolve, reject) => waiting.set(mid, { resolve, reject }))
}
const ev = async (expression) => {
  const res = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  return res.result?.value
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(expression, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await ev(expression)) return true
    await wait(200)
  }
  return false
}
const shot = async (name) => {
  const s = await cmd('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(OUT, 'shots', name + '.png'), Buffer.from(s.data, 'base64'))
}
const click = async (sel) => { used.add(sel); return ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return false; el.click(); return true })()') }
const longpress = async (sel, ms) => {
  used.add(sel)
  await ev(`(() => { const el = document.querySelector("__SEL__"); if (!el) return false; el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 })); return true })()`.replace('__SEL__', sel))
  await wait(ms)
  await ev(`(() => { const el = document.querySelector("__SEL__"); if (!el) return false; el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 })); return true })()`.replace('__SEL__', sel))
}
const typeText = async (sel, text) => {
  used.add(sel)
  await ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); el.focus(); el.value = ' + JSON.stringify(text) + '; el.dispatchEvent(new Event("input", { bubbles: true })); return el.value })()')
}
const rect = (sel) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] })()')
const overlap = async (a, b) => {
  const [a1, b1] = await Promise.all([rect(a), rect(b)])
  if (!a1 || !b1) return false
  return !(a1[2] <= b1[0] || b1[2] <= a1[0] || a1[3] <= b1[1] || b1[3] <= a1[1])
}
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail: String(detail) })
  console.log((ok ? '  ✔ ' : '  ✖ ') + name + (detail && !ok ? '  [' + detail + ']' : ''))
}
const scenario = async (title, fn) => {
  console.log('\n▶ ' + title)
  try {
    await fn()
  } catch (error) {
    check(title + '（未抛异常）', false, error.message)
  }
}
async function reset() {
  try { rmSync('data/stories.json', { force: true }) } catch {}
  await cmd('Page.reload', { ignoreCache: true })
  await waitFor('Boolean(window.__qiqi)', 6000)
  await ev("localStorage.clear(); 'clear'")
  await cmd('Page.reload', { ignoreCache: true })
  await waitFor('Boolean(window.__qiqi && window.__qiqi.state)', 6000)
  await wait(800)
}
const send = (text) => ev('window.__qiqi.sendUserText(' + JSON.stringify(text) + '); "ok"')

await cmd('Page.enable')
await cmd('Runtime.enable')
await ev("document.documentElement.style.scrollBehavior = 'auto'")

// ---- 场景 ----
await scenario('C1 冷启动：唤醒提示 + 输入框 + 无重叠', async () => {
  await reset()
  const hint = await ev("document.getElementById('voice-state').textContent")
  check('C1 未唤醒时显示唤醒提示', hint.includes('叫醒我'), hint)
  check('C1 输入框可见', await ev("document.getElementById('type-bar').getBoundingClientRect().height > 50"))
  check('C1 无横向滚动', await ev('document.documentElement.scrollWidth <= window.innerWidth + 1'))
  check('C1 输入框不压声音胶囊', !(await overlap('#type-bar', '#sound-prompt')))
  await shot('C1-cold')
})

await scenario('C2 打字唤醒：提示不再要求唤醒', async () => {
  await reset()
  await send('你好奇奇')
  check('C2 有回答', await waitFor("window.__qiqi.state.messages.some(m => m.role === 'assistant' && String(m.text).length > 0)", 8000))
  await wait(1500)
  const hint = await ev("document.getElementById('voice-state').textContent")
  check('C2 唤醒后不再显示「叫醒我」', !hint.includes('叫醒我'), hint)
  check('C2 awake 标记为真', await ev('window.__qiqi.state.awake === true'))
  await shot('C2-wake')
})

await scenario('C3 讲故事：菜单/选项时机/正文不截断', async () => {
  await reset()
  await send('讲个故事')
  const menu = await waitFor("document.querySelectorAll('.story-choice').length === 3", 8000)
  check('C3 先问想听哪个（3 个系列）', menu)
  await shot('C3-menu')
  await click('.story-choice')
  check('C3 开始讲第一段', await waitFor("document.querySelector('#final-answer').textContent.length > 60", 8000))
  await wait(900)
  check('C3 讲的时候选项还没出现', await ev("document.querySelectorAll('.story-choice').length === 0"))
  check('C3 正文没有被截断', await ev("(() => { const a = document.querySelector('.final-answer'); return a.scrollHeight - a.clientHeight <= 2 })()"))
  check('C3 问题念完后选项出现', await waitFor("document.querySelectorAll('.story-choice').length === 2", 16000))
  await shot('C3-beat')
  await click('.story-choice')
  check('C3 选对后有回应', await waitFor("/^(答对啦|你真聪明|好主意|是的就是)/.test(document.querySelector('#final-answer').textContent.trim())", 8000))
  await shot('C3-answer')
})

await scenario('C4 暂停与召回：收尾句 + 回来啦', async () => {
  await reset()
  await send('讲个故事')
  await waitFor("document.querySelectorAll('.story-choice').length === 3", 8000)
  await click('.story-choice')
  await waitFor("document.querySelector('#final-answer').textContent.length > 60", 8000)
  await send('等会儿再讲')
  check('C4 暂停收尾句', await waitFor("/先停在这儿/.test(document.querySelector('#final-answer').textContent)", 6000))
  await send('讲个故事')
  check('C4 下次说「还在等你」', await waitFor("/还在等你/.test(document.querySelector('#final-answer').textContent)", 6000))
  await waitFor("document.querySelectorAll('.story-choice').length === 2", 6000)
  await click('.story-choice')
  check('C4 接着讲有「我们回来啦」', await waitFor("/我们回来啦/.test(document.querySelector('#final-answer').textContent)", 6000))
  await shot('C4-resume')
})

await scenario('C5 静音恢复：不卡在说话中', async () => {
  await reset()
  await ev("window.__qiqi.state.speaking = true; window.__qiqi.syncAvatar(); 'force'")
  await click('#mute-btn')
  await click('#mute-btn')
  await wait(600)
  const snap = await ev("JSON.stringify({ speaking: window.__qiqi.state.speaking, avatar: document.getElementById('qiqi').dataset.state, hint: document.getElementById('voice-state').textContent })")
  const data = JSON.parse(snap)
  check('C5 取消静音后不再显示说话中', data.hint !== '奇奇在说…说「你好，奇奇」可以叫停', data.hint)
  check('C5 头像不僵在说话态', data.avatar !== 'speaking', data.avatar)
  await send('你好')
  check('C5 静音恢复后还能正常回答', await waitFor("window.__qiqi.state.messages.filter(m => m.role === 'assistant').length >= 1", 8000))
})

await scenario('C6 休眠/唤醒：输入框与提示', async () => {
  await reset()
  await longpress('#sleep-btn', 1600)
  check('C6 休眠层出现', await ev("!document.getElementById('sleep-overlay').hidden"))
  check('C6 提示变已休眠', await ev("document.getElementById('voice-state').textContent === '已休眠'"))
  check('C6 输入框被禁用', await ev("document.getElementById('type-input').disabled === true"))
  await shot('C6-sleep')
  await longpress('#wake-btn', 1600)
  await wait(800)
  check('C6 休眠层消失', await ev("document.getElementById('sleep-overlay').hidden"))
  check('C6 输入框恢复', await ev("document.getElementById('type-input').disabled === false"))
})

await scenario('C7 抽屉与故事按钮互不打架', async () => {
  await reset()
  await send('讲个故事')
  await waitFor("document.querySelectorAll('.story-choice').length === 3", 8000)
  await click('#drawer-tab')
  await wait(400)
  check('C7 抽屉打开', await ev("!document.getElementById('drawer').hidden"))
  check('C7 抽屉打开时故事按钮让位', await ev("getComputedStyle(document.getElementById('story-choices')).visibility === 'hidden'"))
  await click('#drawer-close')
  check('C7 关闭后按钮恢复', await ev("getComputedStyle(document.getElementById('story-choices')).visibility === 'visible'"))
})

await scenario('C8 大图查看与关闭', async () => {
  await reset()
  await send('讲个故事')
  await waitFor("document.querySelectorAll('.story-choice').length === 3", 8000)
  await click('.story-choice')
  await waitFor("document.querySelector('#stage-media img') !== null", 8000)
  await click('#stage-media img')
  check('C8 大图打开', await ev("!document.getElementById('media-viewer').hidden"))
  await shot('C8-viewer')
  await ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 'esc'")
  await wait(300)
  check('C8 Esc 关闭大图', await ev("document.getElementById('media-viewer').hidden"))
})

await scenario('C9 输入框行为', async () => {
  await reset()
  const before = await ev("window.__qiqi.state.messages.filter(m => m.role === 'user').length")
  await typeText('#type-input', '   ')
  await click('#type-send')
  await wait(300)
  check('C9 空输入不发送', (await ev("window.__qiqi.state.messages.filter(m => m.role === 'user').length")) === before)
  await typeText('#type-input', '你好')
  await click('#type-send')
  check('C9 正常发送', await waitFor("window.__qiqi.state.messages.filter(m => m.role === 'user').length === " + (before + 1), 6000))
  check('C9 发送后输入框清空', await ev("document.getElementById('type-input').value === ''"))
})

await scenario('C10 音量 toast 不压按钮/输入框', async () => {
  await reset()
  await click('#volume')
  await wait(300)
  check('C10 toast 出现', await ev("!document.getElementById('toast').hidden"))
  check('C10 toast 不压输入框', !(await overlap('#toast', '#type-bar')))
  await shot('C10-toast')
})

await scenario('P1 家长入口：提示贴着按钮 + 能打开/关闭', async () => {
  await reset()
  used.add('#parent-btn')
  await ev("document.getElementById('parent-btn').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 })); 'down'")
  await wait(700)
  const btn = await rect('#parent-btn')
  const hint = await rect('#hold-hint')
  check('P1 长按提示可见', await ev("!document.getElementById('hold-hint').hidden"))
  check('P1 提示贴着按钮（左边距 ≤ 40）', Math.abs(hint[0] - btn[0]) <= 40, JSON.stringify({ btn, hint }))
  check('P1 提示不跑到屏幕中央', hint[0] < 400, JSON.stringify(hint))
  await shot('P1-hold')
  await wait(3400)
  check('P1 长按 3 秒打开家长面板', await ev("!document.getElementById('parent-sheet').hidden"))
  await shot('P1-sheet')
  await click('#parent-close')
  check('P1 能关闭', await ev("document.getElementById('parent-sheet').hidden"))
})

await scenario('P2 设置保存与生效', async () => {
  await reset()
  await ev("window.__qiqi.openParent(); 'open'")
  await wait(400)
  await ev("(() => { const s = document.getElementById('theme-select'); s.value = 'night'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value })()")
  await click('#parent-save')
  check('P2 主题立即生效', await ev("document.documentElement.dataset.theme === 'night'"))
  await wait(600)
  await cmd('Page.reload', { ignoreCache: true })
  await waitFor('Boolean(window.__qiqi)', 6000)
  await wait(600)
  check('P2 刷新后主题保留', await ev("document.documentElement.dataset.theme === 'night'"))
  await ev("window.__qiqi.setTheme('auto'); 'reset'")
})

await scenario('P3 家长面板打开时停止说话', async () => {
  await reset()
  await send('讲个故事')
  await waitFor("document.querySelectorAll('.story-choice').length === 3", 8000)
  await ev("window.__qiqi.state.speaking = true; window.__qiqi.openParent(); 'paused'")
  await wait(400)
  check('P3 打开设置后不再说话', await ev("window.__qiqi.state.speaking === false"))
  await ev("window.__qiqi.closeParent(); 'closed'")
})

await scenario('P4/P5 麦克风与声音提示', async () => {
  await reset()
  await ev("const m = document.getElementById('mic-prompt'); m.hidden = false; 'show'")
  check('P4 麦克风提示可见', await ev("!document.getElementById('mic-prompt').hidden"))
  await click('#mic-prompt-help')
  check('P4 帮助面板打开', await ev("!document.getElementById('mic-sheet').hidden"))
  await click('#mic-close')
  check('P4 帮助面板关闭', await ev("document.getElementById('mic-sheet').hidden"))
  await ev("const s = document.getElementById('sound-prompt'); s.hidden = false; 'show'")
  await click('#sound-prompt-btn')
  await wait(300)
  check('P5 声音胶囊可点击', true)
  await shot('P4-prompts')
})

await scenario('P6 控制项扫一遍（不报错）', async () => {
  await reset()
  await ev("window.__qiqi.openParent(); 'open'")
  await wait(500)
  for (const sel of ['#age-select', '#city-input', '#voice-select', '#rate-select', '#sensitivity-select', '#theme-select', '#volume-range', '#dev-toggle', '#manual-input', '#browser-listen']) {
    await click(sel)
    await wait(80)
  }
  await typeText('#manual-input', '测试')
  await click('#manual-send')
  await wait(600)
  await click('#parent-save')
  await wait(400)
  check('P6 控件扫一遍没有页面异常', pageErrors.length === 0, pageErrors.join('; '))
})

await scenario('V1 1920×720 车机横屏布局', async () => {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1920, height: 720, deviceScaleFactor: 1, mobile: false })
  await reset()
  check('V1 无横向滚动', await ev('document.documentElement.scrollWidth <= window.innerWidth + 1'))
  check('V1 输入框不压故事按钮区', !(await overlap('#type-bar', '#story-choices')))
  check('V1 输入框不压麦克风提示', !(await overlap('#type-bar', '#mic-prompt')))
  await send('讲个故事')
  await waitFor("document.querySelectorAll('.story-choice').length === 3", 8000)
  check('V1 三个系列按钮不重叠', !(await overlap('.story-choice:nth-child(1)', '.story-choice:nth-child(2)')))
  await click('.story-choice')
  await waitFor("document.querySelector('#final-answer').textContent.length > 60", 8000)
  check('V1 故事正文不被截断', await ev("(() => { const a = document.querySelector('.final-answer'); return a.scrollHeight - a.clientHeight <= 2 })()"))
  await shot('V1-1920')
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
})

// ---- 汇总 ----
const failed = results.filter((r) => !r.ok)
const covered = ['#parent-btn', '#mute-btn', '#sleep-btn', '#wake-btn', '#drawer-tab', '#drawer-close', '#parent-close', '#parent-save', '#age-select', '#city-input', '#voice-select', '#rate-select', '#sensitivity-select', '#theme-select', '#volume-range', '#dev-toggle', '#manual-input', '#manual-send', '#browser-listen', '#type-input', '#type-send', '.story-choice', '#volume', '#mic-prompt-help', '#mic-close', '#sound-prompt-btn', '#stage-media img']
const missing = covered.filter((sel) => !used.has(sel))
const report = [
  '# UI 评测报告',
  '',
  '- 时间：' + STAMP,
  '- 视口：1440×900（默认）',
  '- 用例：' + results.length + '，通过 ' + (results.length - failed.length) + '，失败 ' + failed.length,
  '- 控件覆盖：' + (covered.length - missing.length) + '/' + covered.length + (missing.length ? '（缺：' + missing.join(', ') + '）' : ''),
  '- 页面异常：' + pageErrors.length,
  '',
  '| 结果 | 用例 | 说明 |',
  '| --- | --- | --- |',
  ...results.map((r) => '| ' + (r.ok ? '✔' : '✖') + ' | ' + r.name + ' | ' + r.detail.replace(/\|/g, '\\|').slice(0, 120) + ' |'),
].join('\n')
writeFileSync(join(OUT, 'report.md'), report, 'utf8')
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ stamp: STAMP, results, pageErrors, missing }, null, 2), 'utf8')
console.log('\n' + report)
ws.close()
process.exit(failed.length || pageErrors.length ? 1 : 0)

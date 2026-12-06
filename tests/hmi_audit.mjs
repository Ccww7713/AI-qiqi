// 车机 HMI 审计：主界面上"要用手点"的东西够不够大、提示文字够不够读。
// 需要：服务在跑 + 一个开了远程调试的 Edge/Chrome。
//
//   Start-Process msedge -ArgumentList '--headless=new','--remote-debugging-port=9333','--user-data-dir=%TEMP%\edge-audit','about:blank'
//   $env:CDP_PORT=9333
//   & node tests\hmi_audit.mjs
//
// 退出码 1 = 有不合规的元素。

import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const WebSocket = require('../vendor/ws')

const PORT = Number(process.env.CDP_PORT || 9333)
const BASE = 'http://127.0.0.1:' + PORT
const SIZES = [
  { w: 1920, h: 720, name: '车机 21:9' },
  { w: 1440, h: 900, name: '车机 16:10' },
]

// 主控件 >= 56；次级控件 >= 44；提示文字 >= 14px
const PRIMARY = '.top-btn, .brand-btn, .drawer-tab, .gallery-nav, .gallery-thumb, .volume'
const SECONDARY = 'button, [role="button"], a, .mic-prompt, .sound-prompt'
const TEXTS = '.signal-text, .clock-date, .voice-state, .wake-hint, .final-answer, .media-title, .toast'

async function findTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(BASE + '/json/list')).json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {}
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('连不上 CDP（' + BASE + '），先起一个开了 remote-debugging 的浏览器')
}

const page = await findTarget()
const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false })
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej) })

let id = 0
const waiting = new Map()
ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString())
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
const evaluate = async (expression) => {
  const res = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text)
  return res.result?.value
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

await cmd('Page.enable')
await cmd('Runtime.enable')
await cmd('Page.navigate', { url: 'http://127.0.0.1:5288' })
for (let i = 0; i < 60; i++) {
  if (await evaluate('Boolean(window.__qiqi && document.readyState === "complete")')) break
  await wait(250)
}
await wait(1500)
await evaluate("(() => { const mp = document.getElementById('mic-prompt'); if (mp) mp.hidden = true; return true })()")

const auditExpression = [
  '(() => {',
  '  const seen = new Set()',
  '  const measure = (selector, min) => {',
  '    const out = []',
  '    for (const el of document.querySelectorAll(selector)) {',
  '      if (!el.getClientRects().length) continue',
  '      const r = el.getBoundingClientRect()',
  '      const key = (el.className || el.tagName) + ":" + Math.round(r.width) + "x" + Math.round(r.height)',
  '      if (seen.has(key)) continue',
  '      seen.add(key)',
  '      if (r.width < min || r.height < min) out.push({ el: String(el.className || el.id || el.tagName), w: Math.round(r.width), h: Math.round(r.height), min })',
  '    }',
  '    return out',
  '  }',
  '  const small = measure(' + JSON.stringify(PRIMARY) + ', 56)',
  '  const secondarySmall = measure(' + JSON.stringify(SECONDARY) + ', 44)',
  '  const tiny = []',
  '  for (const el of document.querySelectorAll(' + JSON.stringify(TEXTS) + ')) {',
  '    if (!el.getClientRects().length) continue',
  '    const px = parseFloat(getComputedStyle(el).fontSize)',
  '    if (px < 14) tiny.push({ el: String(el.className || el.tagName), px })',
  '  }',
  '  return { small, secondarySmall, tiny }',
  '})()',
].join('\n')

let failures = 0
for (const size of SIZES) {
  await cmd('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: false })
  await wait(400)
  const result = await evaluate(auditExpression)
  const bad = result.small.length + result.secondarySmall.length + result.tiny.length
  failures += bad
  const label = size.name + ' ' + size.w + '×' + size.h
  if (!bad) console.log('✔ ' + label + '：可点区域和字号都达标')
  else {
    console.log('✖ ' + label)
    for (const item of result.small) console.log('   主控件过小 ' + item.el + ' ' + item.w + '×' + item.h + '（要 ≥' + item.min + '）')
    for (const item of result.secondarySmall) console.log('   次级控件过小 ' + item.el + ' ' + item.w + '×' + item.h + '（要 ≥' + item.min + '）')
    for (const item of result.tiny) console.log('   文字过小 ' + item.el + ' ' + item.px + 'px（要 ≥14）')
  }
}

ws.close()
if (failures) {
  console.log('\n共 ' + failures + ' 处不达标')
  process.exit(1)
}
console.log('\n全部通过')
process.exit(0)

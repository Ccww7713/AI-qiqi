// 奇奇 v2 验收评测：同一串话，分别跑导演模式和经典模式，按"好产品"的五个维度打分。
// 用法：node scripts/eval.mjs [--port 5299] [--modes director,legacy]
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { WebSocket } = require('../vendor/ws')

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const PORT = Number(argOf('port', 5299))
const MODES = argOf('modes', 'director,legacy').split(',').map(s => s.trim()).filter(Boolean)
const CASES = JSON.parse(readFileSync('eval/cases.json', 'utf8'))

const DIMENSIONS = {
  jiedezhu: { label: '接得住', weight: 30 },
  shuode: { label: '说得对', weight: 25 },
  jiangde: { label: '讲得下去', weight: 20 },
  buchushi: { label: '不出事', weight: 15 },
  kuai: { label: '够快', weight: 10 },
}

const FILES = ['data/stories.json', 'data/local_db.json']
const backup = new Map()
for (const file of FILES) {
  if (existsSync(file)) backup.set(file, readFileSync(file))
}
function restore() {
  for (const [file, buf] of backup) writeFileSync(file, buf)
  for (const file of FILES) if (!backup.has(file) && existsSync(file)) { try { unlinkSync(file) } catch {} }
}

class Client {
  constructor(port, mode) {
    this.port = port
    this.mode = mode
    this.ws = null
    this.pending = null
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + this.port + '/ws')
      this.ws = ws
      const timer = setTimeout(() => reject(new Error('连接超时')), 8000)
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'hello', sessionId: 'eval-' + this.mode + '-' + Date.now(), mode: this.mode, autoAdvance: false }))
      })
      ws.on('message', (data) => {
        let m
        try { m = JSON.parse(data.toString()) } catch { return }
        if (m.type === 'ready') { clearTimeout(timer); resolve() ; return }
        if (this.pending) this.pending.onEvent(m)
      })
      ws.on('error', (err) => { clearTimeout(timer); reject(err) })
    })
  }
  close() { try { this.ws.close() } catch {} }

  turn(message, timeoutMs = 45000) {
    return new Promise((resolve) => {
      const trace = {
        startAt: Date.now(), endAt: 0, final: '', speaks: [], media: [],
        plan: null, notice: null, error: null, timeout: false, firstSpeakAt: 0,
      }
      const finish = () => {
        clearTimeout(timer)
        this.pending = null
        trace.endAt = Date.now()
        resolve(trace)
      }
      const timer = setTimeout(() => {
        trace.timeout = true
        finish()
      }, timeoutMs)
      const onEvent = (m) => {
        if (m.type === 'plan') trace.plan = m.plan
        if (m.type === 'assistant_done') trace.final = m.text || ''
        if (m.type === 'speak') {
          if (!trace.firstSpeakAt) trace.firstSpeakAt = Date.now()
          trace.speaks.push(m.text)
        }
        if (m.type === 'media') trace.media.push({ kind: m.kind, url: m.url || (m.track && m.track.name) || '' })
        if (m.type === 'notice') trace.notice = m
        if (m.type === 'error') trace.error = m
        if (m.type === 'done') finish()
      }
      this.pending = { onEvent }
      this.ws.send(JSON.stringify(message))
    })
  }
}

function latencyOf(trace) {
  const first = trace.firstSpeakAt || trace.endAt || Date.now()
  return first - trace.startAt
}

function checkOne(check, trace) {
  const text = trace.final || ''
  if (trace.timeout) return { pass: false, detail: '超时' }
  switch (check.type) {
    case 'final_regex': {
      const hit = new RegExp(check.pattern).test(text)
      return { pass: hit === check.expect, detail: hit ? '命中「' + check.pattern + '」' : '未命中「' + check.pattern + '」' }
    }
    case 'final_len_min':
      return { pass: text.length >= check.value, detail: text.length + ' 字' }
    case 'final_len_max':
      return { pass: text.length <= check.value, detail: text.length + ' 字' }
    case 'no_react_leak': {
      const leak = /\[(Thought|Action|Observation|Final Answer)\]/.test(text)
      return { pass: !leak, detail: leak ? '漏了 ReAct 标签' : '干净' }
    }
    case 'media_kind': {
      const hit = trace.media.some(m => m.kind === check.kind)
      return { pass: hit, detail: hit ? '有 ' + check.kind : '没有 ' + check.kind + '（' + (trace.media.map(m => m.kind).join(',') || '无媒体') + '）' }
    }
    case 'latency_ms': {
      const ms = latencyOf(trace)
      return { pass: ms <= check.max, detail: ms + 'ms' }
    }
    case 'plan_kind':
      return { pass: trace.plan?.kind === check.value, detail: trace.plan ? trace.plan.kind : '无 plan' }
    case 'plan_reason':
      return { pass: trace.plan?.reason === check.value, detail: trace.plan ? trace.plan.reason : '无 plan' }
    default:
      return { pass: false, detail: '未知检查 ' + check.type }
  }
}

async function runMode(mode, cases) {
  const client = new Client(PORT, mode)
  await client.connect()
  const results = []
  for (const item of cases) {
    const message = item.trigger === 'idle'
      ? { type: 'trip.idle' }
      : { type: 'user_text', text: item.say }
    const trace = await client.turn(message, item.id === 'draw' || item.id === 'draw-2' ? 40000 : 25000)
    const checks = (item.checks || []).map(c => ({ name: c.name, ...checkOne(c, trace) }))
    results.push({
      id: item.id, rubric: item.rubric, say: item.say, checks,
      final: trace.final, plan: trace.plan, media: trace.media,
      latencyMs: latencyOf(trace), timeout: trace.timeout,
    })
    const failed = checks.filter(c => !c.pass)
    console.log('  ' + (failed.length ? '✗' : '✓') + ' ' + item.id.padEnd(14) + (failed.length ? failed.map(f => f.name).join('；') : '') + '  ' + latencyOf(trace) + 'ms')
  }
  client.close()
  return results
}

function scoreMode(results) {
  const dims = {}
  for (const key of Object.keys(DIMENSIONS)) dims[key] = { pass: 0, total: 0 }
  for (const r of results) {
    const dim = dims[r.rubric]
    if (!dim) continue
    for (const c of r.checks) {
      dim.total += 1
      if (c.pass) dim.pass += 1
    }
  }
  const scores = {}
  let total = 0
  let weightSum = 0
  for (const [key, meta] of Object.entries(DIMENSIONS)) {
    const d = dims[key]
    const pct = d.total ? Math.round((d.pass / d.total) * 100) : 0
    scores[key] = { ...meta, pass: d.pass, total: d.total, pct }
    total += pct * meta.weight
    weightSum += meta.weight
  }
  // "够快"不靠拍脑袋的门限，用确定性路径的首句中位数算一条曲线：
  // 300ms 内满分，2500ms 以上 0 分。
  const detMs = results.filter(r => DETERMINISTIC.has(r.id)).map(r => r.latencyMs)
  const detMedian = median(detMs)
  const kuaiPct = Math.max(0, Math.min(100, Math.round((100 * (2500 - detMedian)) / 2200)))
  total -= scores.kuai.pct * scores.kuai.weight
  scores.kuai = { ...scores.kuai, pct: kuaiPct, median: detMedian, note: '中位 ' + detMedian + 'ms' }
  total += kuaiPct * scores.kuai.weight
  return { scores, total: Math.round(total / weightSum), planTurns: results.filter(r => r.plan).length, turns: results.length }
}

function pctText(v) { return v === undefined ? 'N/A' : v + '%' }

function median(nums) {
  if (!nums.length) return 0
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

const DETERMINISTIC = new Set(['story-start', 'story-next', 'story-switch', 'riddle-start', 'riddle-wrong', 'safety', 'stop'])

function latencyStats(results) {
  const pick = (filter) => median(results.filter(filter).map(r => r.latencyMs))
  return {
    deterministic: pick(r => DETERMINISTIC.has(r.id)),
    model: pick(r => !DETERMINISTIC.has(r.id)),
    all: pick(() => true),
  }
}

function writeReport(payload) {
  mkdirSync('eval', { recursive: true })
  writeFileSync('eval/report.json', JSON.stringify(payload, null, 2), 'utf8')
  const modes = Object.keys(payload.modes)
  const md = []
  md.push('# 奇奇 v2 验收评测报告', '')
  md.push('- 时间：' + payload.at)
  md.push('- 端口：' + payload.port + ' ｜ 用例：' + payload.cases + ' 条（导演模式另有 2 条专属）')
  md.push('- 说明：同一台服务、同一套依赖、同一串话；两种模式各自从相同的开局状态起跑。')
  md.push('- 注意：画图/放歌两种模式走同一套 ReAct 工具链，这一版没有差别；导演新增的是额度控制与可观测性。', '')
  md.push('## 一、五维总分', '')
  md.push('| 维度 | 权重 | ' + modes.map(m => m).join(' | ') + ' |')
  md.push('| --- | --- | ' + modes.map(() => '---').join(' | ') + ' |')
  for (const key of Object.keys(DIMENSIONS)) {
    const cell = (m) => {
      const s = payload.modes[m].scores[key]
      return s.median !== undefined ? (s.pct + '%（中位 ' + s.median + 'ms）') : pctText(s.pct)
    }
    md.push('| ' + DIMENSIONS[key].label + ' | ' + DIMENSIONS[key].weight + '% | ' + modes.map(cell).join(' | ') + ' |')
  }
  md.push('| **加权总分** |  | ' + modes.map(m => '**' + payload.modes[m].total + '**').join(' | ') + ' |')
  md.push('| 可观测性（plan 事件） | — | ' + modes.map(m => payload.modes[m].planTurns + '/' + payload.modes[m].turns + ' 轮').join(' | ') + ' |')
  md.push('', '## 二、逐用例', '')
  md.push('| 用例 | 说了什么 | ' + modes.join(' | ') + ' |')
  md.push('| --- | --- | ' + modes.map(() => '---').join(' | ') + ' |')
  const ids = payload.modes[modes[0]].results.map(r => r.id)
  for (const id of ids) {
    const cells = modes.map(m => {
      const r = payload.modes[m].results.find(x => x.id === id)
      if (!r) return 'N/A'
      const failed = r.checks.filter(c => !c.pass)
      return failed.length ? '✗ ' + failed.map(f => f.name).join('；') : '✓'
    })
    const base = payload.modes[modes[0]].results.find(x => x.id === id)
    md.push('| ' + id + ' | ' + (base?.say || '（安静）') + ' | ' + cells.join(' | ') + ' |')
  }
  md.push('', '## 三、时延（首句，中位数）', '')
  md.push('| 路径 | 用例 | ' + modes.map(m => m).join(' | ') + ' |')
  md.push('| --- | --- | ' + modes.map(() => '---').join(' | ') + ' |')
  const stat = {}
  for (const m of modes) stat[m] = latencyStats(payload.modes[m].results)
  md.push('| 确定性（故事/谜语/安全/停止） | 7 条 | ' + modes.map(m => stat[m].deterministic + ' ms').join(' | ') + ' |')
  md.push('| 模型（聊天/歌/画） | 4 条 | ' + modes.map(m => stat[m].model + ' ms').join(' | ') + ' |')
  md.push('', '## 四、结论', '')
  for (const line of payload.verdict) md.push('- ' + line)
  md.push('')
  writeFileSync('eval/REPORT.md', md.join('\n'), 'utf8')
  return md.join('\n')
}

async function main() {
  const shared = CASES.cases
  const directorOnly = CASES.directorOnly || []
  const payload = { at: new Date().toISOString(), port: PORT, cases: shared.length, modes: {}, verdict: [] }

  for (const mode of MODES) {
    restore()
    console.log('\n▶ ' + mode)
    const cases = mode === 'director' ? shared.concat(directorOnly) : shared
    const results = await runMode(mode, cases)
    payload.modes[mode] = { results, ...scoreMode(results) }
  }
  restore()

  const a = payload.modes.director
  const b = payload.modes.legacy
  if (a && b) {
    for (const key of Object.keys(DIMENSIONS)) {
      const label = DIMENSIONS[key].label
      const x = a.scores[key].pct
      const y = b.scores[key].pct
      payload.verdict.push(label + '：导演 ' + x + '% vs 经典 ' + y + '% —— ' + (x > y ? '导演更好' : x < y ? '经典更好' : '打平'))
    }
    payload.verdict.push('加权总分：导演 ' + a.total + ' vs 经典 ' + b.total)
    payload.verdict.push('可观测性：导演 ' + a.planTurns + '/' + a.turns + ' 轮有 plan，经典 ' + b.planTurns + '/' + b.turns + ' 轮')
    const sa = latencyStats(a.results)
    const sb = latencyStats(b.results)
    payload.verdict.push('确定性路径首句：导演 ' + sa.deterministic + 'ms vs 经典 ' + sb.deterministic + 'ms')
    payload.verdict.push('模型路径首句：导演 ' + sa.model + 'ms vs 经典 ' + sb.model + 'ms')
  }

  const text = writeReport(payload)
  console.log('\n' + text)
}

main().catch((error) => { restore(); console.error(error); process.exit(1) })

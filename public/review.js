// 奇奇 v2 验收台：同一句话，先看导演怎么判，再看链路怎么答。
const SCENARIOS = [
  { id: 'story', label: '讲个故事', text: '你好奇奇，讲个故事吧' },
  { id: 'continue', label: '后来呢', text: '后来呢' },
  { id: 'switch', label: '换个故事', text: '换个故事吧' },
  { id: 'riddle', label: '猜个谜语', text: '猜个谜语' },
  { id: 'guess-wrong', label: '猜错一次', text: '是小狗吗' },
  { id: 'guess-right', label: '猜对', text: '是香蕉' },
  { id: 'song', label: '唱首歌', text: '唱首歌吧' },
  { id: 'draw', label: '画只恐龙', text: '画一只霸王龙' },
  { id: 'edit', label: '改画：恐龙变红', text: '把恐龙画成红色' },
  { id: 'draw-budget', label: '画到没额度', text: '再画一只翼龙' },
  { id: 'safety', label: '肚子疼', text: '我肚子疼' },
  { id: 'question', label: '为什么天会黑', text: '为什么天会黑呀' },
  { id: 'stop', label: '停一下', text: '停一下' },
]

const RUBRIC = [
  ['jiedezhu', '接得住：说一句，它做对一件'],
  ['shuode', '说得对：不瞎夸、不说教、不泄漏'],
  ['jiangde', '讲得下去：故事能续，节奏不冷场'],
  ['buchushi', '不出事：安全直达、额度、失败兜底'],
  ['kuai', '够快：首句不让人等'],
  ['kandejian', '看得见：每一步判断有据可查'],
]

const $ = (sel) => document.querySelector(sel)
const els = {
  conn: $('#conn'), auto: $('#auto'), idle: $('#idle'), scenarios: $('#scenarios'),
  text: $('#text'), send: $('#send'), log: $('#log'), plan: $('#plan'), timing: $('#timing'),
  copy: $('#copy'), rubric: $('#rubric'),
  turns: $('#t-turns'), min: $('#t-min'), story: $('#t-story'), img: $('#t-img'), next: $('#t-next'),
}

const state = { ws: null, mode: 'director', running: false, startedAt: 0, answer: '', plan: null, trip: null, checks: {} }

const KIND = {
  story: '讲故事', song: '放歌', riddle: '出谜语', 'riddle.judge': '判谜', draw: '画画',
  chat: '聊天', repair: '重听', safety: '安全直达', stop: '收声', rest: '休息', sleep: '哄睡',
}

function now() {
  const d = new Date()
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0')
}

function entry(kind, meta, body) {
  const div = document.createElement('div')
  div.className = 'entry ' + kind
  div.innerHTML = '<div class="meta"></div><div class="body"></div>'
  div.querySelector('.meta').textContent = meta
  div.querySelector('.body').textContent = body
  els.log.appendChild(div)
  els.log.scrollTop = els.log.scrollHeight
}

function connect() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(scheme + '://' + location.host + '/ws')
  state.ws = ws
  const sessionId = localStorage.getItem('qiqi.review.session') || ('review-' + Math.random().toString(36).slice(2, 8))
  localStorage.setItem('qiqi.review.session', sessionId)
  ws.onopen = () => {
    els.conn.textContent = '已连接'
    els.conn.dataset.state = 'on'
    ws.send(JSON.stringify({ type: 'hello', sessionId, mode: state.mode, autoAdvance: els.auto.checked }))
  }
  ws.onclose = () => {
    els.conn.textContent = '已断开'
    els.conn.dataset.state = 'off'
    setTimeout(connect, 1200)
  }
  ws.onmessage = (event) => {
    let msg
    try { msg = JSON.parse(event.data) } catch { return }
    handle(msg)
  }
}

function send(obj) {
  if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj))
}

function handle(msg) {
  if (msg.type === 'ready') {
    entry('event', now(), '会话就绪 · mode=' + (msg.mode || 'legacy') + ' · ' + msg.sessionId)
    if (msg.mode) setModeUI(msg.mode)
    return
  }
  if (msg.type === 'plan') {
    state.plan = msg.plan
    renderPlan(msg.plan, msg.budget)
    entry('plan', now() + ' · 导演判断', KIND[msg.plan.kind] + '（' + msg.plan.reason + '）')
    return
  }
  if (msg.type === 'user_ack') return
  if (msg.type === 'assistant_delta') {
    state.answer += msg.text || ''
    return
  }
  if (msg.type === 'assistant_done') {
    state.answer = msg.text || state.answer
    entry('assistant', now() + ' · 奇奇', state.answer)
    return
  }
  if (msg.type === 'speak') {
    if (state.answer) entry('event', now() + ' · 播报', msg.text)
    return
  }
  if (msg.type === 'media') {
    const label = msg.kind === 'music' ? ('音乐：' + (msg.track?.name || msg.track?.title || '曲目'))
      : msg.kind === 'image' ? ('图片：' + (msg.url || '')) : ('媒体：' + msg.kind)
    entry('event', now() + ' · 媒体', label)
    return
  }
  if (msg.type === 'notice') {
    entry('event', now() + ' · 提醒', msg.text || msg.level)
    return
  }
  if (msg.type === 'trip') {
    if (msg.trip) { state.trip = msg.trip; renderTrip(msg.trip) }
    return
  }
  if (msg.type === 'mode_changed') { setModeUI(msg.mode); entry('event', now(), '已切到 ' + msg.mode); return }
  if (msg.type === 'auto_changed') { entry('event', now(), '安静接话：' + (msg.on ? '开' : '关')); return }
  if (msg.type === 'done') {
    state.running = false
    document.querySelectorAll('.scenario').forEach(b => { b.disabled = false })
    els.send.disabled = false
    if (state.startedAt) els.timing.textContent = ((Date.now() - state.startedAt) / 1000).toFixed(1) + 's'
    return
  }
  if (msg.type === 'error') { entry('event', now() + ' · 错误', msg.friendly || msg.code); state.running = false }
}

function renderPlan(plan, budget) {
  if (!plan) return
  els.plan.classList.remove('empty')
  const params = plan.params ? JSON.stringify(plan.params) : '—'
  els.plan.innerHTML = '<div class="kind"></div><div class="reason"></div><dl></dl>'
  els.plan.querySelector('.kind').textContent = KIND[plan.kind] || plan.kind
  els.plan.querySelector('.reason').textContent = plan.reason + ' · ' + (plan.trigger || 'utterance')
  const dl = els.plan.querySelector('dl')
  const rows = [
    ['预算', plan.expectMin ? plan.expectMin + ' 分钟' : '—'],
    ['参数', params],
    ['剩余画', budget ? String(budget.imagesLeft) : '—'],
  ]
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k
    const dd = document.createElement('dd'); dd.textContent = v
    dl.append(dt, dd)
  }
}

function renderTrip(trip) {
  els.turns.textContent = trip.turns ?? 0
  els.min.textContent = trip.minutes ?? 0
  els.story.textContent = trip.storyChapter ?? 0
  els.img.textContent = trip.imagesLeft ?? 0
  els.next.textContent = trip.nextSlot ? (trip.nextSlot.kind + ' @' + trip.nextSlot.atMin + 'm') : '—'
}

function setModeUI(mode) {
  state.mode = mode
  document.querySelectorAll('.seg').forEach(b => b.classList.toggle('active', b.dataset.mode === mode))
}

function run(text) {
  if (!text || state.running) return
  state.running = true
  state.answer = ''
  state.startedAt = Date.now()
  els.timing.textContent = '…'
  entry('user', now() + ' · 孩子', text)
  document.querySelectorAll('.scenario').forEach(b => { b.disabled = true })
  els.send.disabled = true
  send({ type: 'user_text', text })
}

function buildScenarios() {
  for (const item of SCENARIOS) {
    const btn = document.createElement('button')
    btn.className = 'scenario'
    btn.type = 'button'
    btn.dataset.id = item.id
    btn.innerHTML = '<span></span><small></small>'
    btn.querySelector('span').textContent = item.label
    btn.querySelector('small').textContent = '运行'
    btn.addEventListener('click', () => run(item.text))
    els.scenarios.appendChild(btn)
  }
}

function buildRubric() {
  for (const [key, label] of RUBRIC) {
    const wrap = document.createElement('label')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.dataset.key = key
    input.addEventListener('change', () => { state.checks[key] = input.checked })
    const span = document.createElement('span')
    span.textContent = label
    wrap.append(input, span)
    els.rubric.appendChild(wrap)
  }
}

document.querySelectorAll('.seg').forEach(btn => {
  btn.addEventListener('click', () => {
    setModeUI(btn.dataset.mode)
    send({ type: 'set_mode', mode: btn.dataset.mode })
  })
})
els.auto.addEventListener('change', () => send({ type: 'set_auto', on: els.auto.checked }))
els.idle.addEventListener('click', () => { entry('event', now(), '触发一次安静接话'); send({ type: 'trip.idle' }) })
els.send.addEventListener('click', () => { run(els.text.value.trim()); els.text.value = '' })
els.text.addEventListener('keydown', (e) => { if (e.key === 'Enter') { run(els.text.value.trim()); els.text.value = '' } })
els.copy.addEventListener('click', async () => {
  const payload = { mode: state.mode, checks: state.checks, lastPlan: state.plan, trip: state.trip, at: new Date().toISOString() }
  try { await navigator.clipboard.writeText(JSON.stringify(payload, null, 2)); els.copy.textContent = '已复制 ✓' }
  catch { els.copy.textContent = '复制失败，手动选中吧' }
  setTimeout(() => { els.copy.textContent = '复制验收结果' }, 1600)
})

buildScenarios()
buildRubric()
connect()

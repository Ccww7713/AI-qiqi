import test from 'node:test'
import assert from 'node:assert/strict'

// 浏览器环境的最小替身：只为跑通 VoiceController 的打断状态机。
class FakeSocket {
  static last = null
  constructor(url) {
    this.url = url
    this.readyState = 1
    this.sent = []
    FakeSocket.last = this
    setTimeout(() => { if (this.onopen) this.onopen() }, 0)
  }
  send(data) { this.sent.push(data) }
  close() {
    this.readyState = 3
    if (this.onclose) this.onclose()
  }
  emit(message) { if (this.onmessage) this.onmessage({ data: JSON.stringify(message) }) }
}

globalThis.WebSocket = FakeSocket
globalThis.location = { protocol: 'http:', host: '127.0.0.1:5288' }

const { VoiceController, AsrStream } = await import('../public/voice.js')

function make() {
  const events = { barge: [], command: [], wake: [], error: [], states: [] }
  const vc = new VoiceController({
    silenceMs: 2000,
    wakeSilenceMs: 1500,
    maxSpeechMs: 15000,
    followupMs: 8000,
    sensitivity: 3.5,
    bargeMultiplier: 6,
    bargeArmDelayMs: 0,
    bargeWindowMs: 2600,
    bargeCooldownMs: 1200,
    onBarge: (info) => events.barge.push(info),
    onCommand: (text) => events.command.push(text),
    onWake: () => events.wake.push(1),
    onError: (message) => events.error.push(message),
    onState: (mode) => events.states.push(mode),
  })
  vc.mic.running = true
  return { vc, events }
}

function feed(vc, rms, count = 1) {
  for (let i = 0; i < count; i += 1) {
    vc.handleFrame({ pcm: new ArrayBuffer(320), rms, dt: 40 })
  }
}

// 奇奇开口前环境很安静；它一说话，麦克风才收到回声。
function startSpeaking(vc) {
  feed(vc, 0.003, 4)
  vc.onTtsStart()
}

function onset(vc) {
  feed(vc, 0.003, 3)
  feed(vc, 0.09, 3)
}

test('已发出结束包的 ASR 不再缓存音频帧', () => {
  const stream = new AsrStream({})
  stream.stopped = true
  stream.push(new ArrayBuffer(8))
  assert.equal(stream.queue.length, 0, 'stop 之后推帧会让豆包报 last packet received')
})

test('播放中静默不触发打断', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  feed(vc, 0.003, 40)
  assert.equal(vc.mode, 'speaking')
  assert.equal(events.barge.length, 0)
  assert.equal(vc.asr, null)
})

test('播放中听到「你好，奇奇」立刻打断', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  onset(vc)
  assert.ok(vc.asr, 'onset should open an ASR probe')
  assert.ok(FakeSocket.last, 'probe should connect')
  FakeSocket.last.emit({ type: 'partial', text: '你好奇奇' })
  assert.equal(vc.mode, 'listening')
  assert.equal(events.barge.length, 1)
  assert.match(events.barge[0].phrase, /你好奇奇/)
})

test('播放中说别的话不打断', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  onset(vc)
  FakeSocket.last.emit({ type: 'partial', text: '今天天气真好' })
  assert.equal(vc.mode, 'speaking')
  assert.equal(events.barge.length, 0)
})

test('探测句没有唤醒词就静默收摊，不当成指令', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  onset(vc)
  FakeSocket.last.emit({ type: 'final', text: '这个故事真好听' })
  assert.equal(vc.mode, 'speaking')
  assert.equal(vc.asr, null)
  assert.equal(events.command.length, 0)
})

test('打断后接着说，唤醒词后面的话直接当指令', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  onset(vc)
  FakeSocket.last.emit({ type: 'partial', text: '你好奇奇讲个故事' })
  assert.equal(events.barge.length, 1)
  FakeSocket.last.emit({ type: 'final', text: '你好奇奇讲个故事' })
  assert.deepEqual(events.command, ['讲个故事'])
})

test('播放中 ASR 掉线不弹错，也不会卡住', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  onset(vc)
  FakeSocket.last.emit({ type: 'error', message: '识别不可用' })
  assert.equal(vc.asr, null)
  assert.equal(events.error.length, 0)
  assert.equal(vc.mode, 'speaking')
  // 冷却期内不再重连
  onset(vc)
  assert.equal(vc.asr, null)
})

test('奇奇自己说到「奇奇」不会打断（必须带招呼语）', () => {
  const { vc, events } = make()
  startSpeaking(vc)
  onset(vc)
  FakeSocket.last.emit({ type: 'partial', text: '奇奇会讲很多故事' })
  assert.equal(vc.mode, 'speaking')
  assert.equal(events.barge.length, 0)
})

test('ASR 报错后不会再补一条"语音识别连接关闭"', () => {
  const errors = []
  const stream = new AsrStream({ onError: (message) => errors.push(message) })
  stream.start()
  FakeSocket.last.emit({ type: 'error', message: '豆包 ASR 错误：{"error":"Timed out waiting for the next audio packet."}' })
  assert.equal(errors.length, 1, '同一次故障只报一次，第二次会绕过技术词过滤弹到孩子屏幕上')
  assert.match(errors[0], /Timed out/)
})

test('正常拿到 final 结束时不误报错', () => {
  const errors = []
  const stream = new AsrStream({ onError: (message) => errors.push(message), onFinal: () => {} })
  stream.start()
  FakeSocket.last.emit({ type: 'final', text: '讲个故事' })
  assert.deepEqual(errors, [])
})

test('连接自己断了（没有任何错误消息）仍然报一次', () => {
  const errors = []
  const stream = new AsrStream({ onError: (message) => errors.push(message) })
  stream.start()
  FakeSocket.last.close()
  assert.deepEqual(errors, ['语音识别连接关闭'])
})

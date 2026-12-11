const WAKE_PATTERNS = [
  /你(?:好|好呀|好哇|好啊)?奇奇/,
  /嗨奇奇/,
  /奇奇你好/,
]

export function normalizeAsr(text) {
  return String(text || '')
    .replace(/七七|琪琪/g, '奇奇')
    .replace(/\s+/g, '')
    .trim()
}

export function normalizeWakeText(text) {
  return normalizeAsr(text).replace(/[，。！？、,.!?;；:：'"“”‘’]/g, '')
}

export function matchWake(text) {
  const value = normalizeWakeText(text)
  if (!value) return null
  for (const pattern of WAKE_PATTERNS) {
    const match = value.match(pattern)
    if (!match) continue
    const index = match.index || 0
    const after = value.slice(index + match[0].length).replace(/^[呀啊哦呢吧啦的，,。.!！?？]+/, '')
    return { phrase: match[0], before: value.slice(0, index), after }
  }
  return null
}

// 播放中"直接叫停"：不用唤醒词，但只认这些明确说法。
// 词表窄、门限高，是为了不被 TTS 回声和路噪误触。
const STOP_PATTERNS = [
  /^(?:奇奇)?(停|停一停|停一下|停下来|停下|暂停|别讲了|别说了|不要讲了|不要说了|不要讲|别讲|不讲了|我?不想听|不听了|别唱了|别放了|关掉|够了)/,
  /(不想听故事|不要讲故事|不想听这个)/,
]

export function matchStop(text) {
  const value = normalizeWakeText(text)
  if (!value) return false
  return STOP_PATTERNS.some((pattern) => pattern.test(value))
}

// 播放中除了"停"，还包括"换一首/玩游戏/讲故事"这类切换意图：
// 先暂停当前内容，再由上层问孩子想干嘛，别让歌一直放下去。
const INTERRUPT_PATTERNS = [
  ...STOP_PATTERNS,
  /^(?:奇奇)?(换一首|换歌|下一首|再换一首|换一个歌|玩游戏|讲故事|听故事|睡觉|不听了|不想听)/,
]

export function matchInterrupt(text) {
  const value = normalizeWakeText(text)
  if (!value) return false
  return INTERRUPT_PATTERNS.some((pattern) => pattern.test(value))
}

export function isWakeOnly(text) {
  const match = matchWake(text)
  return Boolean(match) && !match.after
}

export function describeMicError(error) {
  const name = error && error.name ? error.name : ''
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return '当前页面或浏览器不能使用麦克风。请使用 Edge/Chrome，并通过 localhost 或 HTTPS 打开。'
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '麦克风权限被拒绝了。请点地址栏的锁/麦克风图标，把麦克风设为“允许”。'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '没有找到麦克风设备。请检查麦克风是否插好，或 Windows 声音设置里的输入设备。'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风被别的程序占用了。请先退出会议/录音/语音软件，再重试。'
  }
  if (name === 'OverconstrainedError') {
    return '麦克风不支持当前录音参数。请换一个输入设备再试。'
  }
  if (!window.isSecureContext) {
    return '当前地址不是安全上下文。浏览器只允许 localhost 或 HTTPS 使用麦克风。'
  }
  return '麦克风没有打开：' + ((error && error.message) || '未知原因')
}

export class VadGate {
  constructor({ silenceMs = 2000, wakeSilenceMs = 1500, maxSpeechMs = 15000, multiplier = 3.5 } = {}) {
    this.silenceMs = silenceMs
    this.wakeSilenceMs = wakeSilenceMs
    this.maxSpeechMs = maxSpeechMs
    this.multiplier = multiplier
    this.reset()
  }

  reset() {
    this.elapsedMs = 0
    this.noiseFloor = 0.006
    this.threshold = 0.012
    this.state = 'silence'
    this.aboveMs = 0
    this.belowMs = 0
    this.speechMs = 0
    this.level = 0
    this.frozen = false
  }

  // 播放中开听：噪声底必须冻结在"奇奇开口之前"的水平。
  // 否则它的声音会把底噪抬到孩子根本盖不过去的高度，永远唤不醒。
  beginBarge(multiplier) {
    if (multiplier) this.multiplier = Math.max(1.5, Math.min(8, Number(multiplier) || 3.5))
    this.elapsedMs = 600
    this.state = 'silence'
    this.aboveMs = 0
    this.belowMs = 0
    this.speechMs = 0
    this.threshold = Math.max(0.012, this.noiseFloor * this.multiplier)
    this.frozen = true
  }

  unfreezeFloor() {
    this.frozen = false
  }

  setMultiplier(value) {
    this.multiplier = Math.max(1.5, Math.min(8, Number(value) || 3.5))
  }

  setSilenceMs(value) {
    this.silenceMs = Math.max(800, Math.min(4000, Number(value) || 2000))
  }

  push(rms, dtMs = 40) {
    const value = Math.max(0, Number(rms) || 0)
    const dt = Math.max(1, Number(dtMs) || 40)
    this.level = Math.min(1, value / 0.08)
    this.elapsedMs += dt
    if (this.elapsedMs < 600) {
      if (!this.frozen) {
        this.noiseFloor = this.noiseFloor * 0.9 + value * 0.1
        this.threshold = Math.max(0.008, this.noiseFloor * this.multiplier)
      }
      return null
    }
    if (!this.frozen) this.threshold = Math.max(0.008, this.noiseFloor * this.multiplier)
    if (this.state === 'silence') {
      if (value > this.threshold) {
        this.aboveMs += dt
        if (this.aboveMs >= 80) {
          this.state = 'speech'
          this.speechMs = 0
          this.belowMs = 0
          return { type: 'onset' }
        }
      } else {
        this.aboveMs = Math.max(0, this.aboveMs - dt * 0.5)
        if (!this.frozen) this.noiseFloor = Math.min(0.05, this.noiseFloor * 0.98 + value * 0.02)
      }
      return null
    }
    this.speechMs += dt
    if (value < this.threshold) this.belowMs += dt
    else this.belowMs = 0
    if (this.belowMs >= this.silenceMs) {
      this.state = 'silence'
      this.aboveMs = 0
      return { type: 'end', reason: 'silence' }
    }
    if (this.speechMs >= this.maxSpeechMs) {
      this.state = 'silence'
      this.aboveMs = 0
      return { type: 'end', reason: 'max' }
    }
    return null
  }
}

export class AsrStream {
  constructor({ onPartial, onFinal, onError, onReady } = {}) {
    this.ws = null
    this.queue = []
    this.stopped = false
    this.closed = false
    this.errored = false
    this.finalText = ''
    this.onPartial = onPartial || (() => {})
    this.onFinal = onFinal || (() => {})
    this.onError = onError || (() => {})
    this.onReady = onReady || (() => {})
  }

  start() {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    this.ws = new WebSocket(scheme + '://' + location.host + '/ws/asr')
    this.ws.binaryType = 'arraybuffer'
    this.ws.onopen = () => {
      try { this.ws.send(JSON.stringify({ type: 'start' })) } catch {}
      this.onReady()
      const pending = this.queue
      this.queue = []
      for (const chunk of pending) this.push(chunk)
    }
    this.ws.onmessage = (event) => {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (message.type === 'partial') {
        this.onPartial(message.text || '')
      } else if (message.type === 'final') {
        this.finalText = message.text || ''
        this.onFinal(this.finalText)
        this.close()
      } else if (message.type === 'error') {
        // 已经报过一次错，紧接着 close() 触发的 onclose 不要再报一遍：
        // 原来会补一条"语音识别连接关闭"，那句绕过技术词过滤，直接弹到孩子屏幕上。
        this.errored = true
        this.onError(message.message || '语音识别不可用')
        this.close()
      }
    }
    this.ws.onerror = () => {
      if (this.closed || this.errored) return
      this.errored = true
      this.onError('语音识别连接失败')
    }
    this.ws.onclose = () => {
      this.closed = true
      if (this.errored) return
      if (!this.stopped && !this.finalText) this.onError('语音识别连接关闭')
    }
  }

  push(arrayBuffer) {
    if (!arrayBuffer || !arrayBuffer.byteLength) return
    // 已经发了结束包，再推音频豆包会报 "last packet has been received already"。
    if (this.stopped || this.closed) return
    if (this.ws && this.ws.readyState === 1) {
      try { this.ws.send(arrayBuffer) } catch {}
    } else if (this.queue.length < 30) {
      this.queue.push(arrayBuffer)
    }
  }

  stop() {
    this.stopped = true
    try {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'stop' }))
    } catch {}
    setTimeout(() => this.close(), 5000)
  }

  close() {
    this.closed = true
    try { this.ws?.close() } catch {}
    this.ws = null
  }
}

export class MicStream {
  constructor() {
    this.stream = null
    this.ctx = null
    this.source = null
    this.filter = null
    this.processor = null
    this.sink = null
    this.running = false
    this.inputRate = 48000
  }

  async start(onFrame) {
    if (this.running) return
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    const Ctx = window.AudioContext || window.webkitAudioContext
    this.ctx = new Ctx()
    this.inputRate = this.ctx.sampleRate
    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.filter = this.ctx.createBiquadFilter()
    this.filter.type = 'highpass'
    this.filter.frequency.value = 100
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1)
    this.sink = this.ctx.createGain()
    this.sink.gain.value = 0
    this.source.connect(this.filter)
    this.filter.connect(this.processor)
    this.processor.connect(this.sink)
    this.sink.connect(this.ctx.destination)
    this.processor.onaudioprocess = (event) => {
      if (!this.running) return
      const input = event.inputBuffer.getChannelData(0)
      let sum = 0
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i]
      const rms = Math.sqrt(sum / input.length)
      const ratio = this.inputRate / 16000
      const outLength = Math.floor(input.length / ratio)
      const out = new Int16Array(outLength)
      for (let i = 0; i < outLength; i++) {
        const pos = i * ratio
        const i0 = Math.floor(pos)
        const i1 = Math.min(i0 + 1, input.length - 1)
        const frac = pos - i0
        const sample = input[i0] * (1 - frac) + input[i1] * frac
        out[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)))
      }
      onFrame({ pcm: out.buffer, rms, dt: (input.length / this.inputRate) * 1000 })
    }
    this.running = true
    await this.ctx.resume().catch(() => {})
  }

  stop() {
    this.running = false
    try { this.processor?.disconnect() } catch {}
    try { this.filter?.disconnect() } catch {}
    try { this.source?.disconnect() } catch {}
    try { this.sink?.disconnect() } catch {}
    try { this.stream?.getTracks().forEach((track) => track.stop()) } catch {}
    try { this.ctx?.close() } catch {}
    this.stream = null
    this.ctx = null
    this.source = null
    this.filter = null
    this.processor = null
    this.sink = null
  }
}

export class VoiceController {
  constructor(options = {}) {
    this.mic = new MicStream()
    this.vad = new VadGate({
      silenceMs: options.silenceMs || 2000,
      wakeSilenceMs: options.wakeSilenceMs || 1500,
      maxSpeechMs: options.maxSpeechMs || 15000,
      multiplier: options.sensitivity || 3.5,
    })
    this.onState = options.onState || (() => {})
    this.onWake = options.onWake || (() => {})
    this.onCommand = options.onCommand || (() => {})
    this.onError = options.onError || (() => {})
    this.onLevel = options.onLevel || (() => {})
    this.onPartial = options.onPartial || (() => {})
    this.followupMs = options.followupMs || 8000
    // 播放中也能被叫醒：门限抬高防回声误触，只在真听到唤醒词时才打断。
    this.onBarge = options.onBarge || (() => {})
    this.onFollowupTimeout = options.onFollowupTimeout || (() => false)
    this.bargeEnabled = options.barge !== false
    this.baseMultiplier = Number(options.sensitivity) || 3.5
    this.bargeMultiplier = Math.max(this.baseMultiplier + 1.5, Number(options.bargeMultiplier) || 6)
    this.bargeWindowMs = Math.max(1200, Number(options.bargeWindowMs) || 2600)
    this.bargeCooldownMs = Math.max(400, Number(options.bargeCooldownMs) || 1200)
    this.bargeArmDelayMs = Math.max(0, Number(options.bargeArmDelayMs ?? 500) || 0)
    this.bargeArmedAt = 0
    this.bargeStartedAt = 0
    this.bargeActive = false
    this.bargeDisabledUntil = 0
    this.mode = 'idle'
    this.asr = null
    this.preRoll = []
    this.preRollBytes = 0
    this.maxPreRollBytes = 9600
    this.followupTimer = null
    this.finalTimer = null
    this.partialText = ''
    this.wakeDetected = false
    this.wakeNotified = false
    this.stopBarged = false
    this.suspended = false
  }

  emit() {
    this.onState(this.mode)
  }

  async start() {
    if (this.mic.running) return true
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const blocked = new Error('mediaDevices unavailable')
        blocked.name = 'SecurityError'
        throw blocked
      }
      await this.mic.start((frame) => this.handleFrame(frame))
    } catch (error) {
      this.mode = 'error'
      this.lastMicError = describeMicError(error)
      this.emit()
      this.onError(this.lastMicError)
      return false
    }
    this.mode = 'waking'
    this.suspended = false
    this.vad.reset()
    this.preRoll = []
    this.preRollBytes = 0
    this.emit()
    return true
  }

  async resumeFromSleep() {
    await this.start()
  }

  sleep() {
    this.mode = 'sleeping'
    this.suspended = true
    this.bargeActive = false
    this.vad.setMultiplier(this.baseMultiplier)
    this.wakeDetected = false
    this.wakeNotified = false
    this.clearTimers()
    this.closeAsr()
    this.mic.stop()
    this.preRoll = []
    this.preRollBytes = 0
    this.emit()
  }

  setSensitivity(value) {
    this.baseMultiplier = Number(value) || 3.5
    this.vad.setMultiplier(this.baseMultiplier)
    this.bargeMultiplier = Math.max(this.baseMultiplier + 1.5, this.bargeMultiplier)
  }

  onTurnStarted() {
    this.mode = 'thinking'
    this.suspended = true
    this.clearTimers()
    this.closeAsr()
    this.emit()
  }

  onTtsStart() {
    this.mode = 'speaking'
    // 关键改动：播放时不再 suspend，麦克风帧继续进来，只是用更高的门限。
    this.suspended = false
    this.closeAsr()
    this.clearTimers()
    this.wakeDetected = false
    this.wakeNotified = false
    this.stopBarged = false
    this.bargeActive = false
    this.bargeStartedAt = 0
    this.bargeArmedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    this.vad.beginBarge(this.bargeMultiplier)
    this.emit()
  }

  onAudioIdle() {
    if (this.mode === 'sleeping' || this.mode === 'resting' || this.mode === 'idle') return
    this.mode = 'followup'
    this.suspended = false
    this.bargeActive = false
    this.vad.setMultiplier(this.baseMultiplier)
    this.vad.reset()
    this.preRoll = []
    this.preRollBytes = 0
    this.armFollowup()
    this.emit()
  }

  manualListen() {
    if (this.mode === 'sleeping') return
    this.clearTimers()
    this.closeAsr()
    this.wakeDetected = false
    this.wakeNotified = false
    this.bargeActive = false
    this.bargeDisabledUntil = 0
    this.mode = 'listening'
    this.suspended = false
    this.vad.setMultiplier(this.baseMultiplier)
    this.vad.reset()
    this.armFollowup()
    this.emit()
  }

  rest(until) {
    this.mode = 'resting'
    this.suspended = true
    this.clearTimers()
    this.closeAsr()
    this.mic.stop()
    this.emit()
    const delay = Math.max(1000, Number(until) - Date.now())
    setTimeout(() => { if (this.mode === 'resting') this.start() }, delay)
  }

  handleFrame(frame) {
    if (this.suspended || this.mode === 'idle' || this.mode === 'thinking' || this.mode === 'sleeping' || this.mode === 'resting') return
    this.onLevel(this.vad.level)
    if (this.mode === 'speaking') {
      this.handleBargeFrame(frame)
      return
    }
    const oldState = this.vad.state
    const event = this.vad.push(frame.rms, frame.dt)
    this.onLevel(this.vad.level)
    if (event?.type === 'onset') {
      this.clearFollowup()
      this.wakeDetected = false
      this.partialText = ''
      this.preRoll = []
      this.preRollBytes = 0
      this.startAsr()
      this.pushAudio(frame.pcm)
      return
    }
    if (event?.type === 'end') {
      this.stopAsr()
      return
    }
    if (this.asr) {
      this.pushAudio(frame.pcm)
      return
    }
    if (this.vad.state === 'silence') {
      this.pushPreRoll(frame.pcm)
    }
  }

  pushPreRoll(chunk) {
    if (!chunk || !chunk.byteLength) return
    this.preRoll.push(chunk)
    this.preRollBytes += chunk.byteLength
    while (this.preRollBytes > this.maxPreRollBytes && this.preRoll.length) {
      const removed = this.preRoll.shift()
      this.preRollBytes -= removed.byteLength
    }
  }

  handleWakePartial(value) {
    if (this.wakeDetected) return
    // 播放中先看"叫停"：孩子说「停一下/我不想听了」不用唤醒词。
    if (this.mode === 'speaking' && matchInterrupt(value)) {
      this.stopBarged = true
      this.wakeDetected = true
      this.enterBarge({ phrase: value, stop: true, interrupt: true })
      return
    }
    const match = matchWake(value)
    if (!match) return
    if (this.mode === 'waking') {
      this.wakeDetected = true
      this.mode = 'listening'
      this.vad.setSilenceMs(this.vad.silenceMs)
      if (!this.wakeNotified) {
        this.wakeNotified = true
        this.onWake(true)
      }
      this.emit()
      return
    }
    if (this.mode === 'speaking') {
      this.wakeDetected = true
      this.enterBarge(match)
    }
  }

  // 播放中听到唤醒词：立刻交还给上层去停音频、断本轮，然后这里转成"听孩子说"。
  enterBarge(match) {
    this.wakeNotified = true
    this.mode = 'listening'
    this.suspended = false
    this.bargeActive = false
    this.bargeDisabledUntil = 0
    this.vad.unfreezeFloor()
    this.vad.setMultiplier(this.baseMultiplier)
    this.vad.setSilenceMs(this.vad.silenceMs)
    this.vad.reset()
    this.emit()
    try {
      this.onBarge({ phrase: match?.phrase || '', after: match?.after || '', stop: Boolean(match?.stop), interrupt: Boolean(match?.interrupt) })
    } catch {}
  }

  handleBargeFrame(frame) {
    if (!this.bargeEnabled || this.mic.running === false) return
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (now - this.bargeArmedAt < this.bargeArmDelayMs) return
    if (now < this.bargeDisabledUntil) return
    if (this.asr) {
      this.asr.push(frame.pcm)
      if (this.bargeActive && now - this.bargeStartedAt > this.bargeWindowMs) this.stopBargeProbe()
      return
    }
    const event = this.vad.push(frame.rms, frame.dt)
    this.onLevel(this.vad.level)
    if (event?.type === 'onset') {
      this.bargeStartedAt = now
      this.bargeActive = true
      this.startAsr()
      if (this.asr) this.asr.push(frame.pcm)
      return
    }
    if (event?.type === 'end' && this.bargeActive) this.stopBargeProbe()
    if (this.bargeActive && now - this.bargeStartedAt > this.bargeWindowMs) this.stopBargeProbe()
  }

  // 探测结束（没听到唤醒词）：静默收掉，别打扰奇奇讲故事。
  stopBargeProbe() {
    if (!this.bargeActive) return
    this.bargeActive = false
    this.bargeDisabledUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + this.bargeCooldownMs
    const asr = this.asr
    this.asr = null
    if (asr) {
      asr.stopped = true
      try { asr.close() } catch {}
    }
    this.vad.reset()
  }

  startAsr() {
    this.finalTimer = null
    this.partialText = ''
    this.wakeDetected = false
    this.vad.setSilenceMs(this.mode === 'waking' ? this.vad.wakeSilenceMs : this.vad.silenceMs)
    this.asr = new AsrStream({
      onPartial: (text) => {
        const value = normalizeAsr(text)
        this.partialText = value
        this.onPartial(value)
        this.handleWakePartial(value)
      },
      onFinal: (text) => {
        this.clearFinalTimer()
        const value = normalizeAsr(text || this.partialText)
        if (this.mode === 'speaking' && !this.wakeDetected) {
          if (matchInterrupt(value)) {
            this.stopBarged = true
            this.wakeDetected = true
            this.enterBarge({ phrase: value, stop: true, interrupt: true })
            return
          }
          const late = matchWake(value)
          if (late) {
            this.wakeDetected = true
            this.enterBarge(late)
            this.handleFinal(value)
          } else {
            this.stopBargeProbe()
          }
          return
        }
        this.handleFinal(text || this.partialText)
      },
      onError: (message) => {
        this.clearFinalTimer()
        this.asr = null
        if (this.mode === 'speaking') {
          this.bargeActive = false
          this.bargeDisabledUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 15000
          this.vad.reset()
          return
        }
        if (this.mode === 'waking' || this.mode === 'listening') {
          this.onError(message || '语音识别暂不可用')
          this.mode = 'waking'
          this.vad.reset()
          this.emit()
        }
      },
    })
    this.asr.start()
    for (const chunk of this.preRoll) this.asr.push(chunk)
    this.preRoll = []
    this.preRollBytes = 0
  }

  pushAudio(chunk) {
    if (this.asr) this.asr.push(chunk)
  }

  stopAsr() {
    if (!this.asr) return
    this.asr.stop()
    this.finalTimer = setTimeout(() => {
      if (this.asr) {
        const value = this.partialText
        this.asr.close()
        this.asr = null
        this.handleFinal(value)
      }
    }, 2500)
  }

  clearFinalTimer() {
    if (this.finalTimer) clearTimeout(this.finalTimer)
    this.finalTimer = null
  }

  closeAsr() {
    this.clearFinalTimer()
    this.bargeActive = false
    if (this.asr) {
      try { this.asr.close() } catch {}
      this.asr = null
    }
  }

  handleFinal(rawText) {
    // 叫停已经在 partial 阶段交给上层了，final 不要再派一次
    if (this.stopBarged) {
      this.stopBarged = false
      this.closeAsr()
      this.partialText = ''
      return
    }
    const text = normalizeAsr(rawText)
    const woke = this.wakeDetected
    const wasWaking = this.mode === 'waking' || woke
    const match = matchWake(text)
    this.closeAsr()
    this.partialText = ''
    if (wasWaking) {
      if (!match && !woke) {
        this.mode = 'waking'
        this.wakeDetected = false
        this.wakeNotified = false
        this.vad.reset()
        this.emit()
        return
      }
      if (!this.wakeNotified) {
        this.wakeNotified = true
        this.onWake(false)
      }
      this.wakeDetected = false
      this.wakeNotified = false
      const command = (match ? match.after : text).trim()
      if (command.length >= 2) {
        this.sendCommand(command)
      } else {
        this.mode = 'listening'
        this.vad.reset()
        this.armFollowup()
        this.emit()
      }
      return
    }
    if (match) {
      const command = (match.after || '').trim()
      if (command.length >= 2) { this.sendCommand(command); return }
      this.mode = 'listening'
      this.vad.reset()
      this.armFollowup()
      this.emit()
      return
    }
    if (text.length >= 2) {
      this.sendCommand(text)
    } else {
      this.mode = 'listening'
      this.vad.reset()
      this.armFollowup()
      this.emit()
    }
  }

  sendCommand(text) {
    this.clearTimers()
    this.closeAsr()
    this.wakeDetected = false
    this.wakeNotified = false
    this.mode = 'thinking'
    this.suspended = true
    this.bargeActive = false
    this.vad.setMultiplier(this.baseMultiplier)
    this.vad.reset()
    this.emit()
    this.onCommand(text)
  }

  armFollowup(ms = this.followupMs) {
    this.clearFollowup()
    this.followupTimer = setTimeout(() => {
      if (this.mode !== 'followup' && this.mode !== 'listening') return
      // 先给上层一次"主动拉回孩子"的机会；它接管了就别关麦
      let handled = false
      try { handled = this.onFollowupTimeout() === true } catch {}
      if (handled) return
      this.mode = 'waking'
      this.suspended = false
      this.wakeDetected = false
      this.wakeNotified = false
      this.bargeActive = false
      this.vad.setMultiplier(this.baseMultiplier)
      this.vad.reset()
      this.emit()
    }, ms)
  }

  // 上层说"再等一会儿"（比如故事选项还亮着）时用
  extendFollowup(ms = this.followupMs) {
    if (this.mode !== 'followup' && this.mode !== 'listening') return
    this.vad.reset()
    this.armFollowup(ms)
    this.emit()
  }

  clearFollowup() {
    if (this.followupTimer) clearTimeout(this.followupTimer)
    this.followupTimer = null
  }

  clearTimers() {
    this.clearFollowup()
    this.clearFinalTimer()
  }
}

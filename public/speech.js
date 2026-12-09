import { AudioEngine } from './audio.js'

function normalizeAsr(text) {
  return String(text || '')
    .replace(/^(七七|琪琪|奇奇)(?=你好|在吗|讲|唱|画|我|你)/, '奇奇')
    .replace(/(^|[，。！？\s])(七七|琪琪)(?=你好|在吗|讲|唱|画|我|你)/g, '$1奇奇')
    .trim()
}

function pickBrowserVoice() {
  if (!('speechSynthesis' in window)) return null
  const voices = window.speechSynthesis.getVoices() || []
  const zh = voices.filter(v => /zh[-_]CN|Chinese|中文|普通话/i.test(v.lang + ' ' + v.name))
  const preferred = zh.find(v => /Yunxia|Yunxi|Kangkang|Yunyang/i.test(v.name))
    || zh.find(v => /Xiaoxiao|Xiaoyi|Yaoyao|Huihui/i.test(v.name))
  return preferred || zh[0] || null
}

export class TtsQueue {
  constructor(audio, { onCaption, onProvider, onIdle } = {}) {
    this.audio = audio
    this.queue = []
    this.running = false
    this.aborts = new Set()
    this.muted = false
    this.onCaption = onCaption || (() => {})
    this.onProvider = onProvider || (() => {})
    this.onIdle = onIdle || (() => {})
    // 字幕由音频引擎在"真的开始响"的那一刻回调，不再是拿到响应就切。
    this.audio.onCaption = (text) => this.onCaption(text)
  }

  get busy() {
    return this.running || this.queue.length > 0
  }

  enqueue(text, options = {}) {
    const value = String(text || '').trim()
    if (!value || this.muted) return
    this.queue.push({ text: value, options })
    this.#pump()
  }

  async #pump() {
    if (this.running) return
    this.running = true
    while (this.queue.length) {
      const job = this.queue.shift()
      if (this.muted) continue
      await this.#speak(job)
    }
    this.running = false
    this.onIdle()
  }

  async #speak(job) {
    const controller = new AbortController()
    this.aborts.add(controller)
    try {
      this.audio.ensure()
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: job.text,
          voice: job.options.voice,
          rate: job.options.rate,
        }),
        signal: controller.signal,
      })
      if (!res.ok) throw new Error('tts ' + res.status)
      const provider = res.headers.get('x-tts-provider') || 'doubao'
      this.onProvider(provider)
      const type = res.headers.get('content-type') || ''
      if (type.includes('audio/L16') || type.includes('pcm') || type.includes('l16')) {
        const sampleRate = Number(res.headers.get('x-sample-rate')) || 24000
        const buffer = await res.arrayBuffer()
        const scheduled = this.audio.schedulePcm(buffer, sampleRate)
        this.audio.scheduleCaption(scheduled.start, job.text)
      } else {
        const buffer = await res.arrayBuffer()
        const scheduled = await this.audio.decodeAndPlay(buffer)
        this.audio.scheduleCaption(scheduled.start, job.text)
      }
    } catch (error) {
      if (!controller.signal.aborted) await this.#browserSpeak(job.text, job.options)
    } finally {
      this.aborts.delete(controller)
    }
  }

  #browserSpeak(text, options = {}) {
    if (!('speechSynthesis' in window)) return Promise.resolve()
    return new Promise((resolve) => {
      try {
        const utterance = new SpeechSynthesisUtterance(text)
        const voice = pickBrowserVoice()
        if (voice) utterance.voice = voice
        utterance.lang = 'zh-CN'
        utterance.rate = 1 + (Number(options.rate) || 0) / 100
        utterance.pitch = 1.12
        utterance.volume = this.audio.muted ? 0 : this.audio.volume
        utterance.onstart = () => this.onCaption(text)
        utterance.onend = () => resolve()
        utterance.onerror = () => resolve()
        window.speechSynthesis.speak(utterance)
        this.onProvider('browser')
        setTimeout(resolve, 30000)
      } catch {
        resolve()
      }
    })
  }

  stop() {
    this.queue = []
    for (const controller of this.aborts) controller.abort()
    this.aborts.clear()
    this.audio.stop()
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel() } catch {}
    }
  }

  setMuted(value) {
    // 静音只压输出，不清队列：让当前句静默播完，onIdle 才能把“说话中”复位。
    this.muted = Boolean(value)
  }
}

export class MicRecorder {
  constructor() {
    this.stream = null
    this.ctx = null
    this.source = null
    this.processor = null
    this.sink = null
    this.running = false
  }

  async start(onChunk) {
    if (this.running) return
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    const Ctx = window.AudioContext || window.webkitAudioContext
    this.ctx = new Ctx()
    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1)
    this.sink = this.ctx.createGain()
    this.sink.gain.value = 0
    this.source.connect(this.processor)
    this.processor.connect(this.sink)
    this.sink.connect(this.ctx.destination)
    const inputRate = this.ctx.sampleRate
    this.processor.onaudioprocess = (event) => {
      if (!this.running) return
      const input = event.inputBuffer.getChannelData(0)
      const ratio = inputRate / 16000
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
      onChunk(out.buffer)
    }
    this.running = true
    await this.ctx.resume().catch(() => {})
  }

  stop() {
    this.running = false
    try { this.processor?.disconnect() } catch {}
    try { this.source?.disconnect() } catch {}
    try { this.sink?.disconnect() } catch {}
    try { this.stream?.getTracks().forEach(track => track.stop()) } catch {}
    try { this.ctx?.close() } catch {}
    this.stream = null
    this.ctx = null
    this.source = null
    this.processor = null
    this.sink = null
  }
}

export class ServerAsr {
  constructor() {
    this.ws = null
    this.recorder = new MicRecorder()
    this.stopped = false
    this.finalText = ''
    this.partials = []
  }

  async start({ onPartial, onFinal, onError, onReady } = {}) {
    this.stopped = false
    this.finalText = ''
    this.partials = []
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    this.ws = new WebSocket(scheme + '://' + location.host + '/ws/asr')
    this.ws.binaryType = 'arraybuffer'
    let ready = false
    this.ws.onopen = () => {
      try { this.ws.send(JSON.stringify({ type: 'start' })) } catch {}
    }
    this.ws.onmessage = (event) => {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (message.type === 'ready') { ready = true; onReady?.() }
      else if (message.type === 'partial') {
        const text = normalizeAsr(message.text || '')
        this.partials.push(text)
        onPartial?.(text)
      } else if (message.type === 'final') {
        this.finalText = normalizeAsr(message.text || '')
        onFinal?.(this.finalText)
        setTimeout(() => this.close(), 150)
      } else if (message.type === 'error') {
        onError?.(message.message || '语音识别不可用')
        this.close()
      }
    }
    this.ws.onerror = () => onError?.('语音识别连接失败')
    this.ws.onclose = () => { if (!this.stopped && !this.finalText) onError?.('语音识别连接关闭') }
    await this.recorder.start((chunk) => {
      if (this.ws && this.ws.readyState === 1) {
        try { this.ws.send(chunk) } catch {}
      }
    })
  }

  stop() {
    this.stopped = true
    this.recorder.stop()
    try { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'stop' })) } catch {}
    setTimeout(() => this.close(), 5000)
  }

  cancel() {
    this.stopped = true
    this.recorder.stop()
    try { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'cancel' })) } catch {}
    this.close()
  }

  close() {
    try { this.ws?.close() } catch {}
    this.ws = null
  }
}

export class BrowserAsr {
  constructor() {
    this.recognition = null
    this.stopped = false
    this.finalText = ''
  }

  start({ onPartial, onFinal, onError } = {}) {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Recognition) {
      onError?.('这个浏览器不支持语音识别，可以打字给奇奇')
      return false
    }
    this.stopped = false
    this.finalText = ''
    const recognition = new Recognition()
    this.recognition = recognition
    recognition.lang = 'zh-CN'
    recognition.interimResults = true
    recognition.continuous = true
    recognition.maxAlternatives = 1
    let final = ''
    recognition.onresult = (event) => {
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (result.isFinal) final += result[0].transcript
        else interim += result[0].transcript
      }
      this.finalText = normalizeAsr(final)
      onPartial?.(normalizeAsr(final + interim))
    }
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return
      onError?.(event.error === 'not-allowed' ? '没有麦克风权限，可以在设置里切换或打字' : '浏览器识别暂时不可用')
    }
    recognition.onend = () => {
      if (!this.stopped) onFinal?.(this.finalText || '')
    }
    try { recognition.start() } catch (error) { onError?.('浏览器识别启动失败'); return false }
    return true
  }

  stop() {
    this.stopped = true
    try { this.recognition?.stop() } catch {}
    this.recognition = null
  }

  cancel() {
    this.stopped = true
    try { this.recognition?.abort() } catch {}
    this.recognition = null
  }
}

export function browserSpeechAvailable() {
  return 'speechSynthesis' in window
}

export function speakOnce(text) {
  if (!('speechSynthesis' in window)) return
  try {
    const u = new SpeechSynthesisUtterance(text)
    const voice = pickBrowserVoice()
    if (voice) u.voice = voice
    u.lang = 'zh-CN'
    u.rate = 1
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(u)
  } catch {}
}

import { createCaptionClock } from './caption-clock.js'

export class AudioEngine {
  constructor() {
    this.ctx = null
    this.onCaption = null
    this.captionTimer = 0
    this.captionClock = createCaptionClock({
      onCaption: (text) => {
        if (typeof this.onCaption === 'function') this.onCaption(text)
      },
    })
    this.master = null
    this.analyser = null
    this.levelData = null
    this.level = 0
    this.nextTime = 0
    this.sources = new Set()
    this.musicEl = null
    this.musicNodes = []
    this.muted = false
    this.volume = 0.8
    this.onIdle = null
    this.idleNotified = false
  }

  ensure() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext
      this.ctx = new Ctx()
      this.master = this.ctx.createGain()
      this.master.gain.value = this.muted ? 0 : this.volume
      this.master.connect(this.ctx.destination)
      // Tap the post-gain signal for the mascot mouth. The analyser is a
      // passive node: it reads the mixed TTS / music level without touching
      // what the speakers get.
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 1024
      this.analyser.smoothingTimeConstant = 0.35
      this.master.connect(this.analyser)
      this.levelData = new Uint8Array(this.analyser.fftSize)
      this.nextTime = 0
      // 从"没解锁"变成"能放了"时，把排队的字幕接上
      this.ctx.onstatechange = () => { this.syncCaptionTicker() }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {})
    return this.ctx
  }

  // 浏览器自动播放策略：用户没点过页面时，AudioContext 会停在 suspended，
  // 这时排进去的 TTS 一个音都不会出（字幕却照常显示）。
  isLocked() {
    return Boolean(this.ctx) && this.ctx.state !== 'running'
  }

  async unlock() {
    try { this.ensure() } catch {}
    if (!this.ctx) return false
    if (this.ctx.state === 'suspended') {
      try { await this.ctx.resume() } catch {}
    }
    return this.ctx.state === 'running'
  }

  setMuted(value) {
    this.muted = Boolean(value)
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume
    if (this.musicEl) this.musicEl.muted = this.muted
    if (this.muted) this.stop()
    return this.muted
  }

  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, Number(value) || 0))
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume
    if (this.musicEl) this.musicEl.volume = this.volume
    return this.volume
  }

  getVolume() {
    return this.volume
  }

  getLevel() {
    if (!this.analyser || !this.levelData) return 0
    if (this.muted || this.volume <= 0) return 0
    if (!this.ctx || this.ctx.state !== 'running') return 0
    this.analyser.getByteTimeDomainData(this.levelData)
    let sum = 0
    for (let i = 0; i < this.levelData.length; i++) {
      const v = (this.levelData[i] - 128) / 128
      sum += v * v
    }
    const rms = Math.sqrt(sum / this.levelData.length)
    // Unsmoothed on purpose: the mouth gate does the smoothing so it can
    // still see the short gaps between syllables.
    this.level = Math.min(1, rms * 4.6)
    return this.level
  }

  maybeIdle() {
    if (this.idleNotified) return
    if (this.sources.size) return
    if (this.musicEl && !this.musicEl.paused) return
    if (this.musicNodes.length) return
    if (this.ctx && this.nextTime > this.ctx.currentTime + 0.05) return
    this.idleNotified = true
    if (typeof this.onIdle === 'function') this.onIdle()
  }

  schedulePcm(arrayBuffer, sampleRate = 24000) {
    const ctx = this.ensure()
    const total = Math.floor(arrayBuffer.byteLength / 2)
    if (!total) return { start: 0, duration: 0 }
    const buffer = ctx.createBuffer(1, total, sampleRate)
    const data = buffer.getChannelData(0)
    const view = new DataView(arrayBuffer)
    for (let i = 0; i < total; i++) data[i] = view.getInt16(i * 2, true) / 32768
    return this.scheduleBuffer(buffer)
  }

  scheduleBuffer(buffer) {
    const ctx = this.ensure()
    if (!this.master) return { start: 0, duration: 0 }
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(this.master)
    const start = Math.max(ctx.currentTime + 0.06, this.nextTime || 0)
    try { source.start(start) } catch { return { start: 0, duration: 0 } }
    this.nextTime = start + buffer.duration
    this.sources.add(source)
    this.idleNotified = false
    source.onended = () => { this.sources.delete(source); this.maybeIdle() }
    return { start, duration: buffer.duration }
  }

  // 字幕要等这段音频真的开始响再切；由 ctx.currentTime 推进，不是墙钟。
  scheduleCaption(start, text) {
    if (!text) return
    this.captionClock.push(start, text)
    this.syncCaptionTicker()
  }

  syncCaptionTicker() {
    const running = this.ctx && this.ctx.state === 'running'
    if (!running || !this.captionClock.size) {
      if (this.captionTimer) {
        clearInterval(this.captionTimer)
        this.captionTimer = 0
      }
      return
    }
    if (this.captionTimer) return
    this.captionTimer = setInterval(() => {
      if (!this.ctx) { this.syncCaptionTicker(); return }
      this.captionClock.tick(this.ctx.currentTime)
      if (!this.captionClock.size) this.syncCaptionTicker()
    }, 80)
  }

  async decodeAndPlay(arrayBuffer) {
    const ctx = this.ensure()
    const copy = arrayBuffer.slice(0)
    const decoded = await ctx.decodeAudioData(copy)
    return this.scheduleBuffer(decoded)
  }

  stop() {
    // 被打断 / 换一轮时，之前排好的字幕一并作废，别冒出上一轮的残句。
    this.captionClock.clear()
    this.syncCaptionTicker()
    for (const source of this.sources) {
      try { source.stop() } catch {}
    }
    this.sources.clear()
    this.nextTime = this.ctx ? this.ctx.currentTime : 0
    this.stopMusic()
  }

  playWakeChime() {
    const ctx = this.ensure()
    if (!ctx || !this.master) return
    const now = ctx.currentTime + 0.02
    const notes = [523.25, 659.25]
    notes.forEach((frequency, index) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = frequency
      const start = now + index * 0.11
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime(0.22, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.32)
      osc.connect(gain)
      gain.connect(this.master)
      osc.start(start)
      osc.stop(start + 0.34)
    })
  }

  async playUrl(url) {
    this.stop()
    const el = new Audio(url)
    el.preload = 'auto'
    el.muted = this.muted
    el.volume = this.volume
    this.musicEl = el
    this.idleNotified = false
    el.onplay = () => { if (typeof this.onMusicChange === 'function') this.onMusicChange('play') }
    el.onpause = () => { if (typeof this.onMusicChange === 'function') this.onMusicChange('pause') }
    el.onended = () => { this.musicEl = null; if (typeof this.onMusicChange === 'function') this.onMusicChange('ended'); this.maybeIdle() }
    el.onerror = () => {
      const error = el.error
      this.musicEl = null
      if (typeof this.onMusicChange === 'function') this.onMusicChange('error')
      if (typeof this.onMusicError === 'function') this.onMusicError(error)
      this.maybeIdle()
    }
    try {
      await el.play()
    } catch (error) {
      // 自动播放策略拒绝时不是"歌坏了"，交给上层先解锁再重试。
      if (typeof this.onMusicError === 'function') this.onMusicError(error, 'blocked')
    }
    return el
  }

  stopMusic() {
    if (this.musicEl) {
      try { this.musicEl.pause() } catch {}
      try { this.musicEl.currentTime = 0 } catch {}
      this.musicEl = null
    }
    for (const node of this.musicNodes) {
      try { node.stop() } catch {}
    }
    this.musicNodes = []
  }

  playMelody(id = 'twinkle') {
    this.stop()
    const ctx = this.ensure()
    const melodies = {
      twinkle: [261.63, 261.63, 392.0, 392.0, 440.0, 440.0, 392.0, 349.23, 349.23, 329.63, 329.63, 293.66, 293.66, 261.63],
      birthday: [392.0, 392.0, 440.0, 392.0, 523.25, 493.88, 392.0, 392.0, 440.0, 392.0, 587.33, 523.25],
    }
    const notes = melodies[id] || melodies.twinkle
    const beat = 0.42
    let time = ctx.currentTime + 0.08
    const master = ctx.createGain()
    master.gain.value = 0.25
    master.connect(this.master || ctx.destination)
    this.idleNotified = false
    for (let i = 0; i < Math.max(notes.length, 12); i++) {
      const freq = notes[i % notes.length]
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0, time)
      gain.gain.linearRampToValueAtTime(0.6, time + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.001, time + beat * 1.5)
      osc.connect(gain)
      gain.connect(master)
      osc.start(time)
      osc.stop(time + beat * 1.6)
      this.musicNodes.push(osc)
      time += beat
    }
    setTimeout(() => {
      this.musicNodes = []
      this.maybeIdle()
    }, Math.max(1000, (time - ctx.currentTime) * 1000 + 200))
    return time - ctx.currentTime
  }
}

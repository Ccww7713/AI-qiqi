import { AudioEngine } from './audio.js'
import { TtsQueue, BrowserAsr } from './speech.js'
import { VoiceController } from './voice.js'
import { resolveAvatarState, createMouthGate } from './avatar-state.js'
import { answerLayout } from './answer-layout.js'
import { WAKE_REPLY, WAKE_ACK_DELAY_MS, isWakeEcho } from './wake-ack.js'
import { PARENT_HOLD_MS, UNDO_WINDOW_MS, PARENT_IDLE_CLOSE_MS } from './parent-gate.js'
import { resolveMicStatus } from './mic-status.js'
import { classifyVoiceError, voiceErrorToast } from './voice-errors.js'
import { memoryState, loadLines, observeTurn } from './memory-bridge.js'

const $ = (selector, root = document) => root.querySelector(selector)
const now = () => Date.now()
const uid = () => 'm' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36)
const OLD_VOICE = 'zh_female_xiaohe_uranus_bigtts'
const DEFAULT_VOICE = 'zh_male_naiqimengwa_uranus_bigtts'

function read(key, fallback) {
  try {
    const value = localStorage.getItem(key)
    return value == null ? fallback : value
  } catch {
    return fallback
  }
}

function write(key, value) {
  try { localStorage.setItem(key, String(value)) } catch {}
}

function savedVoice() {
  const saved = read('qiqi.voice', '')
  if (!saved || saved === OLD_VOICE) return DEFAULT_VOICE
  return saved
}

// Kids start at 3-5 now. The old onboarding picked an age before the app
// opened; that key is migrated once and ignored afterwards.
const AGE_DEFAULT = '3-5'
function savedAge() {
  const current = read('qiqi.age.v2', '')
  if (current) return current
  write('qiqi.age.v2', AGE_DEFAULT)
  write('qiqi.age', AGE_DEFAULT)
  return AGE_DEFAULT
}

const state = {
  sessionId: read('qiqi.session', ''),
  ageBand: savedAge(),
  city: read('qiqi.city', '北京'),
  voice: savedVoice(),
  rate: Number(read('qiqi.rate', '0')) || 0,
  sensitivity: Number(read('qiqi.sensitivity', '3.5')) || 3.5,
  volume: Number(read('qiqi.volume', '80')),
  muted: read('qiqi.muted', '0') === '1',
  theme: read('qiqi.theme', 'auto'),
  devMode: read('qiqi.dev', '0') === '1' || new URLSearchParams(location.search).get('debug') === '1',
  messages: [],
  current: null,
  currentUser: null,
  turnActive: false,
  turnFinished: false,
  speaking: false,
  pendingMusic: null,
  storyChoice: null,
  awake: false,
  toolBusy: false,
  connected: false,
  ws: null,
  capabilities: null,
  config: null,
  health: null,
  networkBusy: false,
  reconnectTimer: null,
  resetTimer: null,
  restUntil: 0,
  restTimer: null,
  toastTimer: null,
  voiceMode: 'idle',
  previewing: false,
  sleeping: false,
  signalBars: 3,
  lastFinal: '',
  musicBlocked: false,
  caption: '',
  captionActive: false,
  galleryIndex: 0,
  gallerySignature: '',
  bargedIn: false,
  micError: '',
  micHelpSeq: 0,
  micStatus: 'quiet',
  micLevel: 0,
  micPartialSeen: false,
  disconnectedAt: 0,
  parentIdleTimer: null,
  netLost: false,
}
if (!state.sessionId) {
  state.sessionId = (crypto.randomUUID && crypto.randomUUID()) || String(now())
  write('qiqi.session', state.sessionId)
}
if (!Number.isFinite(state.volume)) state.volume = 80

const els = {
  app: $('#app'),
  stage: $('#stage'),
  mascotWrap: $('#mascot-wrap'),
  avatar: $('#qiqi'),
  mascotFallback: $('#qiqi-fallback'),
  finalAnswer: $('#final-answer'),
  stageMedia: $('#stage-media'),
  mediaViewer: $('#media-viewer'),
  viewerBody: $('#viewer-body'),
  viewerClose: $('#viewer-close'),
  voiceState: $('#voice-state'),
  listenRing: $('#listen-ring'),
  clockTime: $('#clock-time'),
  clockDate: $('#clock-date'),
  signal: $('#signal'),
  networkText: $('#network-text'),
  volume: $('#volume'),
  volumeBars: $('#volume-bars'),
  muteBtn: $('#mute-btn'),
  sleepBtn: $('#sleep-btn'),
  parentBtn: $('#parent-btn'),
  drawerTab: $('#drawer-tab'),
  drawer: $('#drawer'),
  drawerList: $('#drawer-list'),
  drawerClose: $('#drawer-close'),
  parentSheet: $('#parent-sheet'),
  memoryStatus: $('#memory-status'),
  storyChoices: $('#story-choices'),
  typeBar: $('#type-bar'),
  typeInput: $('#type-input'),
  typeSend: $('#type-send'),
  parentClose: $('#parent-close'),
  parentSave: $('#parent-save'),
  ageSelect: $('#age-select'),
  cityInput: $('#city-input'),
  voiceSelect: $('#voice-select'),
  voicePreview: $('#voice-preview'),
  rateSelect: $('#rate-select'),
  sensitivitySelect: $('#sensitivity-select'),
  themeSelect: $('#theme-select'),
  volumeRange: $('#volume-range'),
  devToggle: $('#dev-toggle'),
  capList: $('#cap-list'),
  manualInput: $('#manual-input'),
  manualSend: $('#manual-send'),
  browserListen: $('#browser-listen'),
  micPrompt: $('#mic-prompt'),
  soundPrompt: $('#sound-prompt'),
  soundPromptBtn: $('#sound-prompt-btn'),
  micPromptText: $('#mic-prompt-text'),
  micPromptRetry: $('#mic-prompt-retry'),
  micPromptHelp: $('#mic-prompt-help'),
  micSheet: $('#mic-sheet'),
  micClose: $('#mic-close'),
  micHelp: $('#mic-help'),
  micHelpText: $('#mic-help-text'),
  micRetry: $('#mic-retry'),
  micNewTab: $('#mic-newtab'),
  sleepOverlay: $('#sleep-overlay'),
  wakeBtn: $('#wake-btn'),
  restOverlay: $('#rest-overlay'),
  restCountdown: $('#rest-countdown'),
  toast: $('#toast'),
  netBanner: $('#net-banner'),
  holdHint: $('#hold-hint'),
  holdHintText: $('#hold-hint-text'),
  holdHintBar: $('#hold-hint-bar'),
}

const audio = new AudioEngine()
audio.setVolume(state.volume / 100)
audio.setMuted(state.muted)
audio.onIdle = () => { maybeAudioIdle(); syncAvatar() }
audio.onMusicChange = (type) => {
  if (type === 'ended') {
    state.musicEnded = true
    try { voice.onAudioIdle() } catch {}
  }
  if (type === 'error') { state.musicError = true; state.musicPaused = true }
  if (type === 'play') { state.musicEnded = false; state.musicPaused = false; state.musicError = false }
  if (type === 'pause') state.musicPaused = true
  renderStageMedia()
  syncAvatar()
}
audio.onMusicError = (error, kind) => {
  if (kind === 'blocked') return
  showToast('这首歌放不出来，换一首好不好？')
}

const mouthGate = createMouthGate()
let mouthTimer = 0

let tts = null
const voice = new VoiceController({
  // 3–5 岁孩子说话慢、会停顿：静音 3.2 秒才算说完，单段最长 20 秒
  silenceMs: 3200,
  wakeSilenceMs: 1500,
  maxSpeechMs: 20000,
  followupMs: 8000,
  onFollowupTimeout: handleFollowupTimeout,
  sensitivity: state.sensitivity,
  onState: handleVoiceState,
  onWake: handleWake,
  onCommand: handleCommand,
  onBarge: handleBarge,
  onError: handleVoiceError,
  onLevel: handleVoiceLevel,
  onPartial: handleVoicePartial,
})

tts = new TtsQueue(audio, {
  onCaption: (text) => { renderCaption(text) },
  onProvider: (provider) => { state.audioProvider = provider },
  onIdle: () => {
    state.speaking = false
    syncAvatar()
    if (state.previewing) {
      state.previewing = false
      setTimeout(() => voice.onAudioIdle(), 120)
      return
    }
    setTimeout(() => {
      if (state.pendingMusic) playPendingMusic()
      else maybeAudioIdle()
    }, 120)
  },
})
tts.setMuted(state.muted)
if (state.muted) audio.setMuted(true)

function handleVoiceState(mode) {
  state.voiceMode = mode
  document.body.dataset.voice = mode
  if (mode !== 'listening' && mode !== 'followup') state.micPartialSeen = false
  updateMicStatus()
  syncAvatar()
  if (mode === 'error') {
    showMicPrompt('麦克风没打开，奇奇听不见')
  }
}

function handleWake() {
  const fromSleep = Boolean(state.sleeping)
  const audible = ensureAudible()
  try { audio.ensure(); audio.playWakeChime() } catch {}
  state.sleeping = false
  state.awake = true
  state.followupNudges = 0
  els.sleepOverlay.hidden = true
  if (fromSleep) {
    resetStageForWake()
  } else if (els.finalAnswer) {
    els.finalAnswer.textContent = WAKE_REPLY
    state.lastFinal = WAKE_REPLY
  }
  syncAvatar()
  applyTheme()
  // 以前只"叮咚"一声 + 字幕，孩子听不到奇奇回话。现在真的说「我在呀」，
  // 但要先等一拍：孩子常常一口气说完"你好奇奇，讲个故事"，别抢话。
  clearTimeout(wakeAckTimer)
  wakeAckTimer = setTimeout(() => { speakWakeReply(audible) }, WAKE_ACK_DELAY_MS)
}

let wakeAckTimer = 0
let wakeAckAt = 0

function clearWakeAck() {
  if (wakeAckTimer) clearTimeout(wakeAckTimer)
  wakeAckTimer = 0
}

function speakWakeReply(audible) {
  wakeAckTimer = 0
  if (state.sleeping || state.turnActive || state.muted) return
  // 声音没解锁就别白跑一趟 TTS：字幕已经在，右下角也有"打开声音"
  if (!audible || soundLocked()) return
  tts.stop()
  state.turnActive = false
  state.turnFinished = true
  wakeAckAt = now()
  tts.enqueue(WAKE_REPLY, { voice: state.voice, rate: state.rate })
}

// 上游 ASR 的协议级报错（"last packet has been received already" 之类）
// 对家长没有意义，更不该出现在 3-5 岁的屏幕上。
// 语音链路的报错永远不把原文给孩子看（"语音识别连接关闭"这种他看不懂，也会吓到家长）。
// 判定逻辑在 public/voice-errors.js，有单测兜着。
function handleVoiceError(message) {
  const text = message || '语音识别暂时不可用'
  if (classifyVoiceError(text, state.voiceMode) === 'mic') {
    state.micError = text
    showMicPrompt('麦克风没打开，奇奇听不见')
    return
  }
  const at = now()
  if (at - (state.voiceWarnAt || 0) > 20000) {
    state.voiceWarnAt = at
    showToast(voiceErrorToast())
  }
}

// 没点过屏幕时浏览器会挂起 AudioContext：TTS 有字幕、没声音。
function soundLocked() {
  try { return audio.isLocked() } catch { return false }
}

function showSoundPrompt() {
  if (els.soundPrompt) els.soundPrompt.hidden = false
}

function hideSoundPrompt() {
  if (els.soundPrompt) els.soundPrompt.hidden = true
}

function ensureAudible() {
  if (!soundLocked()) {
    hideSoundPrompt()
    return true
  }
  showSoundPrompt()
  // resume() 可能被浏览器拒绝；成功就自己把提示收掉。
  audio.unlock().then((ok) => { if (ok) hideSoundPrompt() }).catch(() => {})
  try { audio.ctx.resume() } catch {}
  if (!soundLocked()) {
    hideSoundPrompt()
    return true
  }
  return false
}

let lastLevelAt = 0
function handleVoiceLevel(level) {
  const time = performance.now()
  if (time - lastLevelAt < 80) return
  lastLevelAt = time
  state.micLevel = Math.min(1, Math.max(0, Number(level) || 0))
  document.documentElement.style.setProperty('--level', String(state.micLevel))
  updateMicStatus()
}

// 主舞台不显示孩子说的中间文字（只显示 Final Answer），但要让人看出"听到了"。
function handleVoicePartial() {
  if (!state.micPartialSeen) {
    state.micPartialSeen = true
    updateMicStatus()
  }
}

// 麦克风四态：quiet / hearing / recognizing / lost
function updateMicStatus() {
  const next = resolveMicStatus({
    mode: state.voiceMode,
    level: state.micLevel,
    threshold: voice.vad ? voice.vad.threshold : 0,
    partialSeen: state.micPartialSeen,
    online: navigator.onLine !== false,
  })
  if (next === state.micStatus) return
  state.micStatus = next
  document.body.dataset.mic = next
}

// "停下/别讲了" 这类话不必再花一轮大模型：本地直接收尾更干脆。
const STOP_RE = /^(停|停下|停一下|停下来|别讲了|不要讲了|别说了|不要说了|安静|安静点|安静一点|闭嘴|够了|不听了|别唱了|不用了|不要了|结束)(吧|啦|呀|了|嘛)?[。！!.~]*$/

function haltPlayback() {
  clearWakeAck()
  tts.stop()
  audio.stop()
  state.pendingMusic = null
  state.speaking = false
  state.turnActive = false
  state.turnFinished = true
  state.bargedIn = false
  try { wsSend({ type: 'interrupt' }) } catch {}
  syncAvatar()
  if (els.finalAnswer) els.finalAnswer.textContent = '好，奇奇停下啦。'
  showToast('奇奇停下啦')
  voice.manualListen()
}

// 孩子安静太久：先主动问一句把人拉回来；再没回应才关麦（退回唤醒词模式）。
function handleFollowupTimeout() {
  if (state.sleeping || state.restUntil > now()) return false
  // 故事选项还亮着：先多等一轮，别催；再没动静就关麦（按钮仍然能点）
  if (state.storyChoice || document.body.dataset.storyChoices === '1') {
    state.storyChoiceWaits = (state.storyChoiceWaits || 0) + 1
    if (state.storyChoiceWaits <= 1) {
      try { voice.extendFollowup(15000) } catch {}
      return true
    }
    return false
  }
  if (state.followupNudges >= 1) return false
  if (state.muted || soundLocked()) return false
  state.followupNudges += 1
  sayLocal('还在吗？还想接着聊吗？')
  return true
}

// 播放中叫停：喊「你好，奇奇」是把话筒交给孩子；
// 说「停一下 / 我不想听了」是直接收尾，不用唤醒词，也不等一轮模型。
function handleBarge(info = {}) {
  const el = audio.musicEl
  const musicAlive = Boolean(el && !el.paused)
  // 音乐正在放：叫停/换一首/想玩别的，都先暂停音乐，再问孩子想干嘛。
  if (musicAlive && (info.stop || info.interrupt)) {
    // 注意：tts.stop() 会连带 audio.stop() 把音乐也停掉，这里不能调
    try { el.pause() } catch {}
    state.musicPaused = true
    state.speaking = false
    state.turnActive = false
    state.turnFinished = true
    state.bargedIn = false
    // 这次探测已经用完了：关掉 ASR，别让它的 final 再触发一次打断
    try { voice.closeAsr() } catch {}
    renderStageMedia()
    syncAvatar()
    askAfterMusicPause()
    return
  }
  tts.stop()
  audio.stop()
  state.pendingMusic = null
  state.speaking = false
  state.turnActive = false
  state.turnFinished = true
  syncAvatar()
  try { wsSend({ type: 'interrupt' }) } catch {}
  if (info.stop || info.interrupt) {
    state.bargedIn = false
    showToast('好，奇奇停下')
    handleCommand(String(info.phrase || '停一下'))
    return
  }
  state.bargedIn = true
  showToast('奇奇在听')
}

const RESUME_MUSIC = /^(继续|继续听|接着听|接着放|继续放|放吧|接着来)/
const NEXT_MUSIC = /^(换一首|换首歌|换歌|下一首|再来一首|换一个)/

function handleCommand(text) {
  const value = String(text || '').trim()
  state.followupNudges = 0
  // 奇奇自己刚说的「我在呀」被外放收回来时，别当成孩子又说了话
  if (wakeAckAt && isWakeEcho(value, now() - wakeAckAt)) return
  // 音乐暂停着：说「继续」直接接着放；说「换一首」先问歌名，不炸一轮模型
  if (state.musicPaused && audio.musicEl) {
    if (RESUME_MUSIC.test(value)) {
      toggleMusic()
      renderCaption('继续听')
      return
    }
    if (NEXT_MUSIC.test(value)) {
      sayLocal('想听什么歌？说个歌名就行。')
      return
    }
  }
  if (STOP_RE.test(value)) {
    haltPlayback()
    return
  }
  sendUserText(value)
}

function musicPlaying() {
  return Boolean(
    (audio.musicEl && !audio.musicEl.paused)
    || (audio.musicNodes && audio.musicNodes.length)
    || state.pendingMusic
  )
}

function currentAvatarState() {
  return resolveAvatarState({
    sleeping: state.sleeping,
    singing: musicPlaying(),
    thinking: state.voiceMode === 'thinking',
    // state.speaking flips as soon as the audio is *scheduled*, so the real
    // signal for "sound is coming out" is the audio engine itself.
    speaking: audioBusy() && !musicPlaying(),
    listening: state.voiceMode === 'listening' || state.voiceMode === 'followup',
  })
}

function syncAvatar() {
  const el = els.avatar
  if (!el) return
  const next = currentAvatarState()
  if (el.dataset.state !== next) el.dataset.state = next
  if (document.body.dataset.avatar !== next) document.body.dataset.avatar = next
  if (next === 'speaking') startMouthLoop()
  else stopMouthLoop()
  renderHint()
}

// 底部提示只跟"当前真实状态"走：睡/休息/想/说/听/待机，不再由某个模块单独写死。
function renderHint() {
  if (!els.voiceState) return
  const resting = state.restUntil > now()
  let text = ''
  if (state.sleeping) text = '已休眠'
  else if (resting) text = '休息一下'
  else if (state.toolBusy) text = '奇奇在找东西…'
  else if (state.voiceMode === 'thinking' || (state.turnActive && !state.speaking)) text = '奇奇在想…'
  else if (state.speaking && (audioBusy() || tts.busy)) text = '奇奇在说…说「停一下」或「你好，奇奇」可以叫停'
  else if (state.voiceMode === 'listening' || state.voiceMode === 'followup') text = '我在听，说完等两秒'
  else if (state.awake) text = '我在，你接着说'
  else text = '说「你好，奇奇」叫醒我'
  els.voiceState.textContent = text

  const locked = state.sleeping || resting
  if (els.typeInput) {
    els.typeInput.disabled = locked
    els.typeInput.placeholder = locked ? '奇奇睡着啦，长按月亮叫醒' : '给奇奇打字，按回车发送'
  }
  if (els.typeSend) els.typeSend.disabled = locked
  document.body.dataset.sleeping = state.sleeping ? '1' : ''
  document.body.dataset.resting = resting ? '1' : ''
}

function startMouthLoop() {
  if (mouthTimer) return
  mouthGate.reset()
  mouthTimer = window.setInterval(() => {
    const el = els.avatar
    if (!el) return
    const open = mouthGate.update(audio.getLevel(), performance.now())
    const next = open ? 'open' : 'closed'
    if (el.dataset.mouth !== next) el.dataset.mouth = next
  }, 60)
}

function stopMouthLoop() {
  if (mouthTimer) {
    window.clearInterval(mouthTimer)
    mouthTimer = 0
  }
  mouthGate.reset()
  if (els.avatar) els.avatar.dataset.mouth = 'open'
}

function connect() {
  if (state.ws && (state.ws.readyState === 0 || state.ws.readyState === 1)) return
  clearTimeout(state.reconnectTimer)
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(scheme + '://' + location.host + '/ws')
  state.ws = ws
  ws.onopen = () => {
    state.connected = false
    wsSend({
      type: 'hello',
      sessionId: state.sessionId,
      ageBand: state.ageBand || undefined,
      city: state.city || undefined,
    })
    updateNetwork()
  }
  ws.onmessage = (event) => {
    let message
    try { message = JSON.parse(event.data) } catch { return }
    handleEvent(message)
  }
  ws.onclose = () => {
    state.connected = false
    state.disconnectedAt = Date.now()
    updateSignal(1, '重连中')
    updateNetBanner()
    // 5 秒还没回来才升级成"网络走丢了"，避免一次瞬断就吓孩子
    clearTimeout(state.netBannerTimer)
    state.netBannerTimer = setTimeout(updateNetBanner, 5200)
    if (state.ws === ws) state.ws = null
    clearTimeout(state.reconnectTimer)
    state.reconnectTimer = setTimeout(connect, 2200)
  }
  ws.onerror = () => {}
}

function wsSend(payload) {
  try {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(payload))
  } catch {}
}

function handleEvent(message) {
  switch (message.type) {
    case 'ready':
      state.connected = true
      state.disconnectedAt = 0
      clearTimeout(state.netBannerTimer)
      updateNetBanner()
      state.capabilities = message.capabilities || state.capabilities
      state.config = message.config || state.config
      updateCapabilities()
      updateSignal(state.signalBars || 3, '在线')
      updateNetwork()
      break
    case 'user_ack': {
      const target = state.currentUser || [...state.messages].reverse().find((item) => item.role === 'user')
      if (target) {
        target.text = message.redacted ? '（已隐藏）' : (message.displayText || target.text)
      }
      if (!els.drawer.hidden) renderDrawer()
      break
    }
    case 'state':
      state.toolBusy = message.phase === 'tool'
      if (message.phase === 'idle') state.bargedIn = false
      syncAvatar()
      break
    case 'react': {
      const assistant = ensureAssistant()
      assistant.trace.push(message)
      if (state.devMode && !els.drawer.hidden) renderDrawer()
      break
    }
    case 'assistant_delta': {
      const assistant = ensureAssistant()
      assistant.text += message.text || ''
      // 有声时字幕框只等"真的开始念的那句"；流式全文留在抽屉里，
      // 否则第一秒会先糊一屏字，再把字幕打回第一句。
      if (state.muted) renderFinalAnswer(assistant.text)
      if (!els.drawer.hidden) renderDrawer()
      break
    }
    case 'assistant_done': {
      const assistant = ensureAssistant()
      assistant.text = message.text || assistant.text
      assistant.fastPath = Boolean(message.fastPath)
      assistant.provider = message.provider || ''
      assistant.done = false
      if (message.story) document.body.dataset.story = '1'
      else delete document.body.dataset.story
      // 只有静音或声音没解锁时才整段上屏；有声时让字幕跟着音频一句一句走。
      if (state.muted || soundLocked()) renderFinalAnswer(assistant.text)
      if (!els.drawer.hidden) renderDrawer()
      break
    }
    case 'speak':
      if (state.sleeping || state.bargedIn) break
      if (state.voiceMode !== 'resting' && !state.speaking) {
        state.speaking = true
        voice.onTtsStart()
        syncAvatar()
      }
      if (!state.muted && message.text) {
        ensureAudible()
        tts.enqueue(message.text, { voice: state.voice, rate: state.rate })
      }
      break
    case 'media':
      handleMedia(message)
      break
    case 'image_pending':
      handleImagePending(message)
      break
    case 'video_pending':
      handleVideo(message, 'pending')
      break
    case 'video_ready':
      handleVideo(message, 'ready')
      break
    case 'video_failed':
      handleVideo(message, 'failed')
      break
    case 'safety':
      if (!els.drawer.hidden) renderDrawer()
      break
    case 'rest':
      showRest(message.until)
      break
    case 'story_choice':
      // 先听完问题再出按钮，别一开始就把答案摆出来
      scheduleStoryChoice(message)
      break
    case 'done':
      completeTurn()
      rememberTurn()
      break
    case 'error':
      showToast(message.friendly || '奇奇刚才没听清，我们再说一次好不好？')
      completeTurn()
      break
    case 'age_changed':
      state.ageBand = message.ageBand || state.ageBand
      write('qiqi.age', state.ageBand)
      break
    case 'city_changed':
      state.city = message.city || state.city
      write('qiqi.city', state.city)
      break
    case 'reset_done':
      state.messages = []
      state.current = null
      state.currentUser = null
      if (els.stageMedia) {
        els.stageMedia.innerHTML = ''
        els.stageMedia.hidden = true
      }
      setAnswerLayout('')
      renderDrawer()
      renderFinalAnswer('')
      break
    default:
      break
  }
}

function ensureAssistant() {
  if (!state.current) {
    const assistant = { id: uid(), role: 'assistant', text: '', trace: [], media: [], done: false }
    state.messages.push(assistant)
    state.current = assistant
  }
  return state.current
}

// 字幕跟读：只显示"正在念的那一句"，长播的故事才不会卡在开头三行。
function renderCaption(text) {
  if (!els.finalAnswer) return
  const value = String(text || '').trim()
  if (!value || state.sleeping) return
  state.caption = value
  state.captionActive = true
  els.finalAnswer.dataset.mode = 'caption'
  els.finalAnswer.dataset.size = value.length > 34 ? 'sm' : value.length > 16 ? 'md' : 'lg'
  els.finalAnswer.textContent = value
  els.finalAnswer.scrollTop = 0
}

function renderFinalAnswer(text) {
  if (!els.finalAnswer) return
  // 快路径的内部标记只给日志用，永远不上屏
  const value = String(text || '').replace(/（快速响应）/g, '').replace(/\n{2,}/g, '\n').trim()
  if (!value) {
    state.captionActive = false
    els.finalAnswer.dataset.mode = 'full'
    els.finalAnswer.dataset.size = 'lg'
    els.finalAnswer.textContent = ''
    return
  }
  // 一旦这轮开始跟读了，整段文字就不再往字幕框里倒——全文留在右侧抽屉。
  if (state.captionActive) return
  els.finalAnswer.dataset.mode = 'full'
  els.finalAnswer.dataset.size = 'sm'
  els.finalAnswer.textContent = value
  els.finalAnswer.scrollTop = 0
}

function completeTurn() {
  state.turnActive = false
  state.turnFinished = true
  if (state.current) state.current.done = true
  dropStalePending()
  if (!els.drawer.hidden) renderDrawer()
  setTimeout(maybeAudioIdle, 500)
  setTimeout(maybeAudioIdle, 1600)
}

function audioBusy() {
  if (state.pendingMusic) return true
  return audioBusyExceptPending()
}

// 只算"真的在响"的音频，不算还没开始放的歌——判断音乐能不能开播时用。
function audioBusyExceptPending() {
  if (audio.sources && audio.sources.size) return true
  if (audio.musicEl && !audio.musicEl.paused) return true
  if (audio.musicNodes && audio.musicNodes.length) return true
  if (audio.ctx && audio.nextTime > audio.ctx.currentTime + 0.05) return true
  return false
}

function maybeAudioIdle() {
  if (!state.turnFinished || state.turnActive) return
  if (state.sleeping) return
  if (tts.busy) return
  // 衔接话术还在响就先别放歌，等最后一句真的念完
  if (audioBusyExceptPending()) return
  if (state.pendingMusic && !state.musicBlocked) {
    playPendingMusic()
    return
  }
  if (audioBusy()) return
  // 故事问题念完了，再把选项亮出来
  revealStoryChoice()
  // 兜底：整轮结束、既没声音也没出过字幕（静音或 TTS 全挂）时，才把全文放上来。
  if (!state.captionActive && state.current) renderFinalAnswer(state.current.text)
  if (state.voiceMode === 'thinking' || state.voiceMode === 'speaking' || state.voiceMode === 'followup') {
    voice.onAudioIdle()
  }
}

// 这一轮说完再记，不挡孩子说话；写不进去就交给模块自己的队列。
function rememberTurn() {
  const said = state.lastSentText
  state.lastSentText = ''
  if (!said) return
  observeTurn(said)
    .then((result) => {
      if (result.facts || result.moments) updateMemoryHint()
    })
    .catch(() => {})
}

function updateMemoryHint() {
  if (!els.memoryStatus) return
  if (!memoryState.online) {
    els.memoryStatus.dataset.state = 'error'
    els.memoryStatus.textContent = '读取失败'
    return
  }
  els.memoryStatus.dataset.state = 'ok'
  els.memoryStatus.textContent = memoryState.count ? '本机 · ' + memoryState.count + ' 条' : '本机 · 还没记住什么'
}

function sendUserText(text) {
  const value = String(text || '').trim().slice(0, 300)
  if (!value) return
  state.followupNudges = 0
  state.storyChoiceWaits = 0
  if (state.sleeping) {
    showToast('奇奇睡着啦，长按月亮叫醒它')
    return
  }
  if (state.restUntil > now()) {
    showToast('奇奇在休息，等一会儿再聊吧')
    return
  }
  if (!state.ws || state.ws.readyState !== 1) {
    showToast('奇奇正在连接，稍等一下')
    connect()
    voice.onAudioIdle()
    return
  }
  try { audio.ensure() } catch {}
  state.awake = true
  renderHint()
  clearWakeAck()
  tts.stop()
  audio.stop()
  state.pendingMusic = null
  state.speaking = false
  syncAvatar()
  state.bargedIn = false
  state.musicBlocked = false
  state.turnActive = true
  state.turnFinished = false
  state.current = null
  const user = { id: uid(), role: 'user', text: value, trace: [], media: [] }
  const assistant = { id: uid(), role: 'assistant', text: '', trace: [], media: [], done: false }
  state.messages.push(user, assistant)
  state.currentUser = user
  state.current = assistant
  els.finalAnswer.textContent = ''
  els.finalAnswer.dataset.mode = 'full'
  els.finalAnswer.dataset.size = 'lg'
  state.caption = ''
  state.captionActive = false
  els.stageMedia.innerHTML = ''
  els.stageMedia.hidden = true
  closeViewer()
  setAnswerLayout('')
  clearStoryChoices()
  voice.onTurnStarted()
  state.lastSentText = value
  wsSend({ type: 'user_text', text: value })
  if (!els.drawer.hidden) renderDrawer()
}

function mediaTarget() {
  if (state.current) return state.current
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    if (state.messages[i].role === 'assistant') return state.messages[i]
  }
  return ensureAssistant()
}

let storyChoiceTimer = 0

// 整段念完（音频和 TTS 队列都空闲）才亮选项：问题永远在这一段最后，
// 不在开头就把答案摆出来。静音/声音没解锁时没有音频可等，直接亮。
function scheduleStoryChoice(message) {
  state.storyChoice = message
  state.storyChoiceWaits = 0
  clearTimeout(storyChoiceTimer)
  storyChoiceTimer = 0
  if (state.muted || soundLocked()) {
    revealStoryChoice()
    return
  }
  // 兜底：TTS 全挂、audio.onIdle 没触发时，60 秒后也要能选
  storyChoiceTimer = setTimeout(revealStoryChoice, 60000)
}

function revealStoryChoice() {
  const message = state.storyChoice
  if (!message) return
  state.storyChoice = null
  clearTimeout(storyChoiceTimer)
  storyChoiceTimer = 0
  renderStoryChoices(message)
}

function renderStoryChoices(message) {
  if (!els.storyChoices) return
  const options = Array.isArray(message.options) ? message.options.slice(0, 3) : []
  if (!options.length) {
    clearStoryChoices()
    return
  }
  els.storyChoices.innerHTML = ''
  for (const option of options) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'story-choice'
    button.textContent = option
    button.addEventListener('click', () => sendUserText(option))
    els.storyChoices.appendChild(button)
  }
  els.storyChoices.hidden = false
  document.body.dataset.storyChoices = '1'
}

function clearStoryChoices() {
  state.storyChoice = null
  clearTimeout(storyChoiceTimer)
  storyChoiceTimer = 0
  if (!els.storyChoices) return
  els.storyChoices.hidden = true
  els.storyChoices.innerHTML = ''
  delete document.body.dataset.storyChoices
}

function handleMedia(message) {
  const assistant = mediaTarget()
  if (message.kind === 'image') {
    const media = { kind: 'image', status: 'ready', url: message.url, caption: message.caption || '', provider: message.provider || '', degraded: Boolean(message.degraded) }
    // 画图时先挂了"正在画"的占位，图回来了就地替换，别并排多出一张空卡。
    const pendingAt = assistant.media.findIndex((item) => item.kind === 'image' && item.status === 'pending')
    if (pendingAt >= 0) assistant.media[pendingAt] = media
    else assistant.media.push(media)
    renderStageMedia()
  } else if (message.kind === 'music') {
    const media = { kind: 'music', track: message.track || {}, provider: message.provider || '', degraded: Boolean(message.degraded) }
    assistant.media.push(media)
    state.pendingMusic = media.track
    state.musicTrack = media.track
    state.musicEnded = false
    renderStageMedia()
  }
  if (!els.drawer.hidden) renderDrawer()
}

// 奇奇开始画了：先在回答区摆一块"正在画"的占位，孩子知道它没偷懒。
function handleImagePending(message) {
  const assistant = mediaTarget()
  if (assistant.media.some((item) => item.kind === 'image' && item.status === 'pending')) return
  assistant.media.push({
    kind: 'image',
    status: 'pending',
    url: '',
    caption: message.caption || '奇奇正在画…',
    provider: message.provider || '',
  })
  renderStageMedia()
  if (!els.drawer.hidden) renderDrawer()
}

// 这一轮结束了还没回来的图（失败/被安全拦下）就别一直转圈。
function dropStalePending() {
  if (!state.current) return false
  const media = state.current.media || []
  const kept = media.filter((item) => !(item.kind === 'image' && item.status === 'pending'))
  if (kept.length === media.length) return false
  state.current.media = kept
  renderStageMedia()
  return true
}

function findVideo(taskId) {
  for (const message of state.messages) {
    for (const media of message.media || []) {
      if (media.kind === 'video' && String(media.taskId) === String(taskId)) return { message, media }
    }
  }
  return null
}

function handleVideo(message, status) {
  let found = message.taskId ? findVideo(message.taskId) : null
  if (!found) {
    const assistant = ensureAssistant()
    const media = {
      kind: 'video',
      taskId: message.taskId || '',
      status: 'pending',
      url: '',
      message: '',
      provider: message.provider || '',
      eta: message.eta || '',
      fallback: '',
    }
    assistant.media.push(media)
    found = { message: assistant, media }
  }
  const media = found.media
  media.status = status
  if (status === 'ready') {
    media.url = message.url || ''
    media.provider = message.provider || media.provider
  } else if (status === 'failed') {
    media.message = message.message || '动画迷路了'
    media.fallback = message.fallback || 'mascot-dance'
    media.provider = message.provider || media.provider
  } else {
    media.eta = message.eta || media.eta
  }
  renderStageMedia()
  if (!els.drawer.hidden) renderDrawer()
}

// 有图/视频时把舞台切成"奇奇在左、内容在右、字幕全宽在下"的回答区；
// 其他时候保持原来的居中布局。只改布局，不动数据。
function setAnswerLayout(mode) {
  const next = mode || ''
  if (next) {
    if (document.body.dataset.answer !== next) document.body.dataset.answer = next
    return
  }
  if (document.body.dataset.answer) delete document.body.dataset.answer
}

function renderStageMedia() {
  if (!els.stageMedia) return
  const media = (state.current && state.current.media) || []
  const layout = answerLayout(media)
  els.stageMedia.innerHTML = ''
  if (!layout.layout) {
    // 普通舞台：音乐卡、生成中的视频卡仍然用原来的小卡片
    const latest = media[media.length - 1]
    if (!latest) {
      els.stageMedia.hidden = true
      setAnswerLayout('')
      closeViewer()
      return
    }
    els.stageMedia.hidden = false
    setAnswerLayout('')
    els.stageMedia.appendChild(mediaCard(latest, false))
    return
  }
  els.stageMedia.hidden = false
  setAnswerLayout('visual')
  if (layout.items.length || layout.pending) {
    els.stageMedia.appendChild(renderGallery(layout.items, layout.pending))
  }
  if (layout.player) els.stageMedia.appendChild(musicPlayer(layout.player))
  const latest = media[media.length - 1]
  if (!layout.player && latest && latest.kind === 'video' && latest.status === 'failed') {
    els.stageMedia.appendChild(mediaCard(latest, true))
  }
}

function gallerySlides(items, pending) {
  const slides = items.map((item) => ({
    kind: item.kind,
    url: item.url,
    caption: item.caption || '',
    provider: item.provider || '',
  }))
  if (pending) slides.push({ kind: 'pending', url: '', caption: pending.caption || '奇奇正在画…' })
  return slides
}

// 多张图排成一本相册：新的那张自动翻出来，可以左右点，也能点开看大图。
function renderGallery(items, pending) {
  const slides = gallerySlides(items, pending)
  if (!slides.length) return document.createElement('div')
  const signature = slides.map((slide) => slide.kind + ':' + slide.url).join('|')
  if (signature !== state.gallerySignature) {
    state.gallerySignature = signature
    state.galleryIndex = slides.length - 1
  }
  const index = Math.min(Math.max(0, state.galleryIndex), slides.length - 1)
  state.galleryIndex = index

  const multi = slides.length > 1
  const wrap = document.createElement('div')
  wrap.className = 'media-gallery'
  wrap.dataset.count = String(slides.length)
  wrap.dataset.multi = multi ? '1' : '0'

  const track = document.createElement('div')
  track.className = 'gallery-track'
  slides.forEach((slide, i) => track.appendChild(gallerySlide(slide, i, index)))
  // 箭头放在 track 里：无论图片多宽多窄，都贴着图片本身，不会飘到画面中间
  if (multi) {
    const prev = document.createElement('button')
    prev.type = 'button'
    prev.className = 'gallery-nav prev'
    prev.setAttribute('aria-label', '上一张')
    prev.textContent = '‹'
    prev.addEventListener('click', () => stepGallery(-1))
    track.appendChild(prev)

    const next = document.createElement('button')
    next.type = 'button'
    next.className = 'gallery-nav next'
    next.setAttribute('aria-label', '下一张')
    next.textContent = '›'
    next.addEventListener('click', () => stepGallery(1))
    track.appendChild(next)
  }
  wrap.appendChild(track)

  if (multi) {
    // 缩略图条：每张 64px，比原来 8px 的圆点好点得多，也顺手把画面填满一点
    const thumbs = document.createElement('div')
    thumbs.className = 'gallery-thumbs'
    slides.forEach((slide, i) => {
      const thumb = document.createElement('button')
      thumb.type = 'button'
      thumb.className = 'gallery-thumb'
      thumb.dataset.active = i === index ? '1' : '0'
      thumb.setAttribute('aria-label', '第 ' + (i + 1) + ' 张')
      if (slide.kind === 'pending') {
        thumb.classList.add('is-pending')
        thumb.textContent = '…'
      } else if (slide.kind === 'video') {
        const play = document.createElement('span')
        play.className = 'thumb-play'
        play.textContent = '▶'
        thumb.appendChild(play)
      } else {
        const img = document.createElement('img')
        img.src = slide.url
        img.alt = ''
        thumb.appendChild(img)
      }
      thumb.addEventListener('click', () => {
        state.galleryIndex = i
        renderStageMedia()
      })
      thumbs.appendChild(thumb)
    })
    wrap.appendChild(thumbs)
  }
  return wrap
}

function stepGallery(delta) {
  const total = (els.stageMedia && els.stageMedia.querySelectorAll('.gallery-slide').length) || 0
  if (total < 2) return
  state.galleryIndex = (state.galleryIndex + delta + total) % total
  renderStageMedia()
}

function gallerySlide(slide, index, activeIndex) {
  const active = index === activeIndex
  if (slide.kind === 'pending') {
    const box = document.createElement('div')
    box.className = 'gallery-slide gallery-pending'
    box.hidden = !active
    const spinner = document.createElement('span')
    spinner.className = 'spinner'
    const copy = document.createElement('span')
    copy.textContent = slide.caption || '奇奇正在画…'
    box.appendChild(spinner)
    box.appendChild(copy)
    return box
  }
  const figure = document.createElement('figure')
  figure.className = 'gallery-slide'
  figure.hidden = !active
  if (slide.kind === 'video') {
    const video = document.createElement('video')
    video.src = slide.url
    video.controls = true
    video.playsInline = true
    video.preload = 'metadata'
    figure.appendChild(video)
    return figure
  }
  const img = document.createElement('img')
  img.src = slide.url
  img.alt = slide.caption || '奇奇画的画'
  img.loading = 'lazy'
  img.addEventListener('click', () => openViewer(slide))
  figure.appendChild(img)
  const caption = document.createElement('figcaption')
  caption.className = 'gallery-caption'
  caption.textContent = slide.caption || '奇奇画的画'
  figure.appendChild(caption)
  return figure
}

// 点开看大图：铺满整个屏幕，点空白处或 ✕ 关掉，不挡字幕也不打断说话。
function openViewer(slide) {
  if (!slide || !els.mediaViewer || !els.viewerBody || slide.kind === 'pending') return
  els.viewerBody.innerHTML = ''
  if (slide.kind === 'video') {
    const video = document.createElement('video')
    video.src = slide.url
    video.controls = true
    video.autoplay = true
    video.playsInline = true
    els.viewerBody.appendChild(video)
  } else {
    const img = document.createElement('img')
    img.src = slide.url
    img.alt = slide.caption || '奇奇画的画'
    els.viewerBody.appendChild(img)
  }
  els.mediaViewer.hidden = false
}

function closeViewer() {
  if (!els.mediaViewer || els.mediaViewer.hidden) return
  els.mediaViewer.hidden = true
  if (els.viewerBody) els.viewerBody.innerHTML = ''
}

function mediaCard(media, compact) {
  if (media.kind === 'image') {
    const card = document.createElement('div')
    card.className = 'media-card'
    const img = document.createElement('img')
    img.src = media.url
    img.alt = media.caption || '奇奇画的画'
    img.loading = 'lazy'
    img.addEventListener('click', () => openViewer({ kind: 'image', url: media.url, caption: media.caption }))
    card.appendChild(img)
    if (!compact) {
      const text = document.createElement('div')
      const title = document.createElement('div')
      title.className = 'media-title'
      title.textContent = media.caption || '奇奇画的画'
      text.appendChild(title)
      if (media.degraded) {
        const small = document.createElement('div')
        small.className = 'media-fallback'
        small.textContent = '备用贴纸'
        text.appendChild(small)
      }
      card.appendChild(text)
    }
    return card
  }
  if (media.kind === 'music') {
    const track = media.track || {}
    const card = document.createElement('div')
    card.className = 'media-card'
    const disc = document.createElement('div')
    disc.className = 'disc'
    card.appendChild(disc)
    const text = document.createElement('div')
    text.className = 'media-text'
    const title = document.createElement('div')
    title.className = 'media-title'
    title.textContent = track.title || '小星星'
    text.appendChild(title)
    if (track.artist) {
      const artist = document.createElement('div')
      artist.className = 'media-artist'
      artist.textContent = track.artist
      text.appendChild(artist)
    }
    const sub = document.createElement('div')
    sub.className = 'media-fallback'
    sub.textContent = !track.url
      ? '这首放不了，奇奇念歌词'
      : state.pendingMusic === media.track ? '等奇奇说完就唱' : '奇奇唱给你听'
    text.appendChild(sub)
    const lyricLine = firstLyricLine(track.lyrics)
    if (lyricLine) {
      const lyric = document.createElement('div')
      lyric.className = 'media-lyrics'
      lyric.textContent = lyricLine
      text.appendChild(lyric)
    }
    card.appendChild(text)
    if (track.url) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = '播放'
      button.addEventListener('click', () => playMusic(track))
      card.appendChild(button)
    }
    return card
  }
  if (media.kind === 'video') {
    if (media.status === 'ready' && media.url) {
      const card = document.createElement('div')
      card.className = 'media-card'
      const video = document.createElement('video')
      video.src = media.url
      video.controls = true
      video.playsInline = true
      video.preload = 'metadata'
      card.appendChild(video)
      return card
    }
    if (media.status === 'failed') {
      const card = document.createElement('div')
      card.className = 'media-pending'
      const text = document.createElement('span')
      text.className = 'dance'
      text.textContent = '🦕'
      card.appendChild(text)
      const copy = document.createElement('span')
      copy.textContent = media.message || '动画迷路了，奇奇给你跳个舞'
      card.appendChild(copy)
      return card
    }
    const card = document.createElement('div')
    card.className = 'media-pending'
    const spinner = document.createElement('span')
    spinner.className = 'spinner'
    card.appendChild(spinner)
    const copy = document.createElement('span')
    copy.textContent = '奇奇在画会动的画' + (media.eta ? ' · ' + media.eta : '')
    card.appendChild(copy)
    return card
  }
  return document.createElement('span')
}

// 音乐卡片上只露一句歌词当引子，整首留在抽屉/后续字幕里。
function firstLyricLine(lyrics) {
  const lines = String(lyrics || '')
    .split('\n')
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter((line) => line && !/^(词|曲|编曲|作词|作曲|制作|以下歌词|纯音乐)[：:]/.test(line))
    .filter((line) => !/^[（(].*[)）]$/.test(line))
  if (!lines.length) return ''
  return lines[0].slice(0, 28)
}

function playPendingMusic() {
  if (!state.pendingMusic) return
  const track = state.pendingMusic
  state.pendingMusic = null
  playMusic(track)
}

function playMusic(track) {
  if (!track) return
  state.pendingMusic = null
  state.musicTrack = track
  state.musicPaused = false
  state.musicEnded = false
  state.musicError = false
  state.musicAskedAt = 0
  if (state.sleeping) return
  if (!ensureAudible()) {
    // 声音还没解锁：先把歌挂着，点一下屏幕再放
    state.pendingMusic = track
    state.musicBlocked = true
    renderStageMedia()
    return
  }
  state.musicBlocked = false
  try {
    if (track.url) audio.playUrl(track.url)
    else if (track.id === 'twinkle' || track.id === 'birthday') audio.playMelody(track.id)
    else showToast('这首暂时放不了，奇奇念歌词给你听')
    // 音乐播放期间保持"播放中可打断"的门限，孩子喊停/换一首才接得住。
    if (track.url || track.id === 'twinkle' || track.id === 'birthday') {
      try { voice.onTtsStart() } catch {}
    }
  } catch {}
  syncAvatar()
  renderStageMedia()
  if (!els.drawer.hidden) renderDrawer()
}

// ── 音乐播放器：大唱机 + 标题 + 暂停键 ───────────────────────────
function musicPlayer(media) {
  const track = media.track || {}
  const el = audio.musicEl
  const playing = Boolean(el && !el.paused)
  const local = track.id === 'twinkle' || track.id === 'birthday'
  const failed = !track.url && !local
  const pending = !el && state.pendingMusic === track
  const status = failed ? '这首放不了，奇奇念歌词'
    : state.musicError ? '网络断了一下，点重试'
    : pending ? '等奇奇说完就唱'
    : state.musicEnded ? '播完啦'
    : playing ? '正在播放' : '已暂停'
  const wrap = document.createElement('div')
  wrap.className = 'music-player'
  wrap.dataset.playing = playing ? '1' : '0'
  wrap.dataset.state = failed ? 'failed' : state.musicError ? 'error' : pending ? 'pending' : state.musicEnded ? 'ended' : playing ? 'playing' : 'paused'

  const disc = document.createElement('div')
  disc.className = 'music-disc'
  const label = document.createElement('div')
  label.className = 'music-label'
  label.textContent = '♪'
  disc.appendChild(label)

  const meta = document.createElement('div')
  meta.className = 'music-meta'
  const title = document.createElement('div')
  title.className = 'music-title'
  title.textContent = track.title || '奇奇的歌'
  meta.appendChild(title)
  if (track.artist) {
    const artist = document.createElement('div')
    artist.className = 'music-artist'
    artist.textContent = track.artist
    meta.appendChild(artist)
  }
  const line = document.createElement('div')
  line.className = 'music-status'
  line.textContent = status
  meta.appendChild(line)
  const lyric = firstLyricLine(track.lyrics)
  if (lyric) {
    const lyricLine = document.createElement('div')
    lyricLine.className = 'music-lyrics'
    lyricLine.textContent = lyric
    meta.appendChild(lyricLine)
  }

  wrap.appendChild(disc)
  wrap.appendChild(meta)
  if (!failed) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'music-toggle'
    if (pending) {
      button.disabled = true
      button.textContent = '稍等'
    } else {
      button.textContent = playing ? '暂停' : state.musicError ? '重试' : state.musicEnded ? '重播' : '播放'
      button.addEventListener('click', toggleMusic)
    }
    wrap.appendChild(button)
  }
  return wrap
}

function toggleMusic() {
  const el = audio.musicEl
  if (!el) {
    if (state.musicTrack) playMusic(state.musicTrack)
    return
  }
  if (el.paused) {
    try { const p = el.play(); if (p && p.catch) p.catch(() => {}) } catch {}
    try { voice.onTtsStart() } catch {}
    state.musicPaused = false
    state.musicEnded = false
    state.musicAskedAt = 0
    renderStageMedia()
    syncAvatar()
    return
  }
  try { el.pause() } catch {}
  state.musicPaused = true
  renderStageMedia()
  syncAvatar()
  askAfterMusicPause()
}

function askAfterMusicPause() {
  if (state.musicAskedAt && now() - state.musicAskedAt < 5000) return
  state.musicAskedAt = now()
  sayLocal('想换一首，还是玩点别的？')
}

// 不经过模型：一句本地话术，走同一个 TTS 队列和字幕时钟
function sayLocal(text) {
  const value = String(text || '').trim()
  if (!value) return
  renderCaption(value)
  state.turnActive = false
  state.turnFinished = true
  if (state.muted || soundLocked()) return
  try { voice.onTtsStart() } catch {}
  state.speaking = true
  syncAvatar()
  tts.enqueue(value)
}

function renderDrawer() {
  if (!els.drawerList) return
  els.drawerList.innerHTML = ''
  if (!state.messages.length) {
    const empty = document.createElement('div')
    empty.className = 'fine-print'
    empty.textContent = '还没有对话。叫一声「你好，奇奇」吧。'
    els.drawerList.appendChild(empty)
    return
  }
  for (const message of state.messages) {
    if (message.role === 'user') {
      const row = document.createElement('div')
      row.className = 'history-user'
      row.textContent = message.text || '…'
      els.drawerList.appendChild(row)
      continue
    }
    const wrap = document.createElement('div')
    wrap.className = 'history-assistant'
    const bubble = document.createElement('div')
    bubble.className = 'history-bubble'
    bubble.textContent = message.text || '…'
    wrap.appendChild(bubble)
    if (message.fastPath || message.provider || message.media && message.media.length) {
      const meta = document.createElement('div')
      meta.className = 'history-meta'
      if (message.fastPath) meta.appendChild(badge('快速响应', false))
      if (message.provider) meta.appendChild(badge(message.provider, false))
      if (message.media && message.media.length) meta.appendChild(badge('媒体 ' + message.media.length, true))
      wrap.appendChild(meta)
    }
    for (const media of message.media || []) {
      const card = mediaCard(media, true)
      if (card) wrap.appendChild(card)
    }
    if (state.devMode && message.trace && message.trace.length) {
      const details = document.createElement('details')
      details.className = 'history-details'
      const summary = document.createElement('summary')
      summary.textContent = '思考过程 · ' + message.trace.length + ' 步'
      details.appendChild(summary)
      for (const event of message.trace) {
        const row = document.createElement('div')
        row.className = 'trace-row'
        const tag = document.createElement('span')
        tag.className = 'trace-tag'
        tag.textContent = event.phase === 'thought' ? 'Thought' : event.phase === 'action' ? 'Action' : 'Observation'
        const text = document.createElement('div')
        text.className = 'trace-text'
        if (event.phase === 'action') {
          text.textContent = (event.tool || 'tool') + ' ' + JSON.stringify(event.args || {})
        } else if (event.phase === 'observation') {
          text.textContent = (event.tool || 'tool') + ' · ' + (event.summary || '') + (event.ok === false ? ' · 失败' : '')
        } else {
          text.textContent = event.text || ''
        }
        row.appendChild(tag)
        row.appendChild(text)
        details.appendChild(row)
        if (event.data) {
          const raw = document.createElement('pre')
          raw.className = 'trace-raw'
          raw.textContent = JSON.stringify(event.data, null, 2)
          details.appendChild(raw)
        }
      }
      wrap.appendChild(details)
    }
    els.drawerList.appendChild(wrap)
  }
  els.drawerList.scrollTop = els.drawerList.scrollHeight
}

function badge(text, warm) {
  const node = document.createElement('span')
  node.className = 'mini-badge' + (warm ? ' warm' : '')
  node.textContent = text
  return node
}

function renderCapabilities() {
  if (!els.capList) return
  const caps = state.capabilities
  if (!caps) {
    els.capList.textContent = '读取中……'
    return
  }
  const names = {
    text: '对话', image: '画图', video: '动画', search: '搜索',
    music: '音乐', tts: '语音合成', asr: '语音识别',
  }
  els.capList.innerHTML = ''
  for (const key of Object.keys(names)) {
    const value = caps[key]
    if (!value || typeof value !== 'object') continue
    const row = document.createElement('div')
    row.className = 'cap-row'
    const label = document.createElement('span')
    label.textContent = names[key]
    const info = document.createElement('b')
    info.textContent = (value.primary || '-') + (value.available ? ' · 可用' : ' · 缺 Key')
    row.appendChild(label)
    row.appendChild(info)
    els.capList.appendChild(row)
  }
}

function updateSignal(bars, text) {
  const value = Math.max(0, Math.min(4, Number(bars) || 0))
  state.signalBars = value
  if (els.signal) els.signal.dataset.bars = String(value)
  if (els.networkText && text) els.networkText.textContent = text
}

async function updateNetwork() {
  if (state.networkBusy) return
  state.networkBusy = true
  const started = performance.now()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)
    const res = await fetch('/api/health', { cache: 'no-store', signal: controller.signal })
    clearTimeout(timer)
    if (!res.ok) throw new Error('health ' + res.status)
    const data = await res.json()
    const latency = performance.now() - started
    state.health = data
    state.capabilities = data.capabilities || state.capabilities
    updateCapabilities()
    if (state.connected) {
      const bars = latency < 250 ? 4 : latency < 600 ? 3 : latency < 1200 ? 2 : 1
      updateSignal(bars, '在线')
    } else {
      updateSignal(1, '重连中')
    }
  } catch {
    if (!navigator.onLine) updateSignal(0, '离线')
    else updateSignal(1, state.connected ? '在线' : '重连中')
  } finally {
    state.networkBusy = false
    updateNetBanner()
  }
}

function updateCapabilities() {
  renderCapabilities()
}

function updateClock() {
  const date = new Date()
  const time = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  if (els.clockTime) els.clockTime.textContent = time
  if (els.clockDate) {
    els.clockDate.textContent = new Intl.DateTimeFormat('zh-CN', {
      month: 'long', day: 'numeric', weekday: 'short',
    }).format(date)
  }
}

function resolveTheme(theme) {
  if (theme === 'night' || theme === 'day') return theme
  const hour = new Date().getHours()
  return (hour >= 19 || hour < 7) ? 'night' : 'day'
}

function applyTheme() {
  // Sleep is always a night scene: it reads as "going to bed" and keeps the
  // full-screen sleep veil light enough that the sleeping pose stays visible.
  if (state.sleeping) {
    document.documentElement.dataset.theme = 'night'
    return
  }
  document.documentElement.dataset.theme = resolveTheme(state.theme)
}

function volumeLevel() {
  if (state.muted || state.volume <= 0) return 0
  if (state.volume <= 20) return 1
  if (state.volume <= 40) return 2
  if (state.volume <= 60) return 3
  if (state.volume <= 80) return 4
  return 5
}

function applyVolume() {
  const level = volumeLevel()
  if (els.volume) els.volume.dataset.level = String(level)
  if (els.volumeRange) els.volumeRange.value = String(state.volume)
  if (els.muteBtn) {
    els.muteBtn.classList.toggle('muted', state.muted)
    els.muteBtn.setAttribute('aria-label', state.muted ? '取消静音' : '静音')
    els.muteBtn.setAttribute('aria-pressed', state.muted ? 'true' : 'false')
    els.muteBtn.title = state.muted ? '取消静音' : '静音'
    const slash = els.muteBtn.querySelector('.mute-slash')
    const wave = els.muteBtn.querySelector('.sound-wave')
    if (slash) slash.style.display = state.muted ? '' : 'none'
    if (wave) wave.style.display = state.muted ? 'none' : ''
  }
  audio.setVolume(state.volume / 100)
  audio.setMuted(state.muted)
  tts.setMuted(state.muted)
  syncAvatar()
}

function toggleMute() {
  state.muted = !state.muted
  write('qiqi.muted', state.muted ? '1' : '0')
  applyVolume()
  if (state.muted) {
    // 孩子乱点一下就静音了，给司机 5 秒反悔的窗口
    showToast('已静音，奇奇还在听', {
      actionLabel: '打开声音',
      ms: UNDO_WINDOW_MS,
      action: () => { if (state.muted) toggleMute() },
    })
  } else {
    showToast('声音回来啦')
  }
}

let browserAsr = null
let browserAsrDone = false

function startBrowserListen() {
  if (browserAsr) {
    showToast('浏览器正在听，说完等一下')
    return
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Recognition) {
    showToast('这个浏览器不支持语音识别，可以在上面打字')
    return
  }
  showToast('浏览器在听，说完稍等一下')
  browserAsrDone = false
  try { audio.ensure() } catch {}
  tts.stop()
  audio.stop()
  voice.sleep()
  const asr = new BrowserAsr()
  browserAsr = asr
  const finish = async (text) => {
    if (browserAsrDone) return
    browserAsrDone = true
    browserAsr = null
    await voice.resumeFromSleep()
    if (text) {
      closeParentSheet()
      sendUserText(text)
    } else {
      showToast('没听清，再试一次或打字')
    }
  }
  const started = asr.start({
    onPartial: () => {},
    onFinal: (text) => finish(String(text || '').trim()),
    onError: (message) => {
      if (browserAsrDone) return
      browserAsrDone = true
      browserAsr = null
      voice.resumeFromSleep()
      showToast(message || '浏览器识别暂时不可用')
    },
  })
  if (!started) {
    browserAsr = null
    voice.resumeFromSleep()
    return
  }
  setTimeout(() => {
    if (!browserAsrDone && browserAsr === asr) {
      try { asr.recognition?.stop() } catch {}
    }
  }, 15000)
}

// 网络走丢时给一条常驻提示：以前只有一个 11px 的"离线"，孩子根本不知道发生了什么。
function updateNetBanner() {
  if (!els.netBanner) return
  const offline = navigator.onLine === false
  const waiting = !state.connected && state.disconnectedAt > 0 && Date.now() - state.disconnectedAt > 5000
  const lost = offline || waiting
  state.netLost = lost
  document.body.dataset.net = lost ? 'lost' : 'ok'
  els.netBanner.hidden = !lost
  if (lost) {
    els.netBanner.textContent = offline ? '网络走丢了，奇奇在这儿等你' : '网络有点慢，奇奇正在连回来'
  }
  updateMicStatus()
}

function hideToast() {
  if (!els.toast) return
  clearTimeout(state.toastTimer)
  state.toastTimer = null
  els.toast.hidden = true
}

// 普通的 2.6 秒提示；带 action 时多给一个够大的按钮（静音后 5 秒内能反悔）。
function showToast(message, options = {}) {
  if (!els.toast) return
  els.toast.innerHTML = ''
  const text = document.createElement('span')
  text.className = 'toast-text'
  text.textContent = message
  els.toast.appendChild(text)
  if (typeof options.action === 'function' && options.actionLabel) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'toast-action'
    button.textContent = options.actionLabel
    button.addEventListener('click', () => {
      hideToast()
      try { options.action() } catch {}
    })
    els.toast.appendChild(button)
  }
  els.toast.hidden = false
  clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(hideToast, options.ms || 2600)
}

function setVolume(value) {
  state.volume = Math.max(0, Math.min(100, Number(value) || 0))
  write('qiqi.volume', state.volume)
  applyVolume()
}

function showMicPrompt(message) {
  if (state.sleeping) return
  if (message) state.micError = message
  if (els.micPromptText && message) els.micPromptText.textContent = message
  if (els.micPrompt) els.micPrompt.hidden = false
}

function hideMicPrompt() {
  if (els.micPrompt) els.micPrompt.hidden = true
}

async function diagnoseMic() {
  const notes = []
  if (!window.isSecureContext) notes.push('当前地址不是安全上下文；浏览器只允许 localhost 或 HTTPS 使用麦克风。')
  if (window.self !== window.top) notes.push('当前页面在 iframe 里，浏览器可能禁止麦克风；请用下面的「在新窗口打开」。')
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) notes.push('这个浏览器不支持麦克风采集。')
  try {
    if (navigator.permissions && navigator.permissions.query) {
      const status = await navigator.permissions.query({ name: 'microphone' })
      if (status.state === 'denied') notes.push('站点麦克风权限当前是“已拒绝”。')
    }
  } catch {}
  try {
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      const devices = await navigator.mediaDevices.enumerateDevices()
      if (!devices.some((device) => device.kind === 'audioinput')) notes.push('系统没有检测到音频输入设备。')
    }
  } catch {}
  return notes.join(' ')
}

async function showMicHelp(message) {
  state.micError = message || state.micError || '麦克风没有打开。'
  state.micHelpSeq += 1
  const seq = state.micHelpSeq
  hideMicPrompt()
  if (els.micSheet) els.micSheet.hidden = false
  if (els.micHelp) els.micHelp.hidden = false
  if (els.micNewTab) els.micNewTab.hidden = window.self === window.top
  if (els.micHelpText) els.micHelpText.textContent = state.micError
  const extra = await diagnoseMic()
  if (seq !== state.micHelpSeq) return
  if (extra && els.micHelpText) els.micHelpText.textContent = state.micError + ' ' + extra
}

function hideMicHelp() {
  state.micError = ''
  state.micHelpSeq += 1
  if (els.micHelp) els.micHelp.hidden = true
  if (els.micSheet) els.micSheet.hidden = true
}

async function startVoice() {
  try { audio.ensure() } catch {}
  hideMicHelp()
  const ok = await voice.start()
  if (ok) {
    hideMicPrompt()
    write('qiqi.age', state.ageBand)
    write('qiqi.age.v2', state.ageBand)
    wsSend({ type: 'set_age', ageBand: state.ageBand })
    if (state.city) wsSend({ type: 'set_city', city: state.city })
  } else {
    state.micError = voice.lastMicError || '麦克风没有打开，请检查浏览器权限'
    showMicPrompt('麦克风没打开，奇奇听不见')
  }
}

async function autoStart() {
  await startVoice()
}

function openParent() {
  // 家长在看设置时先把声音收住，别在弹层后面继续讲；关掉不自动续播
  tts.stop()
  audio.stop()
  state.speaking = false
  if (state.voiceMode === 'speaking') { try { voice.onAudioIdle() } catch {} }
  syncAvatar()
  els.ageSelect.value = state.ageBand || '3-5'
  els.cityInput.value = state.city || ''
  els.voiceSelect.value = state.voice
  els.rateSelect.value = String(state.rate)
  els.sensitivitySelect.value = String(state.sensitivity)
  els.themeSelect.value = state.theme
  els.volumeRange.value = String(state.volume)
  els.devToggle.checked = state.devMode
  renderCapabilities()
  els.parentSheet.hidden = false
  resetParentIdle()
  // 家长打开时再核对一次记忆状态，避免开机那次偶发超时一直显示「离线」
  loadLines().then(updateMemoryHint).catch(() => {})
}

function closeParent() {
  els.parentSheet.hidden = true
  if (state.parentIdleTimer) clearTimeout(state.parentIdleTimer)
  state.parentIdleTimer = null
}

// 家长在车里常常开一半就去开车了，没人动就自己收起来
function resetParentIdle() {
  if (state.parentIdleTimer) clearTimeout(state.parentIdleTimer)
  state.parentIdleTimer = setTimeout(() => {
    state.parentIdleTimer = null
    if (!els.parentSheet.hidden) closeParent()
  }, PARENT_IDLE_CLOSE_MS)
}

function closeParentSheet() {
  closeParent()
  if (!voice.mic.running && !state.sleeping && !browserAsr) showMicPrompt('麦克风没打开，奇奇听不见')
}

function saveParent() {
  state.ageBand = els.ageSelect.value || state.ageBand
  state.city = els.cityInput.value.trim().slice(0, 20)
  state.voice = els.voiceSelect.value || DEFAULT_VOICE
  state.rate = Number(els.rateSelect.value) || 0
  state.sensitivity = Number(els.sensitivitySelect.value) || 3.5
  state.theme = els.themeSelect.value || 'auto'
  state.devMode = Boolean(els.devToggle.checked)
  setVolume(Number(els.volumeRange.value))
  write('qiqi.age', state.ageBand)
  write('qiqi.age.v2', state.ageBand)
  write('qiqi.city', state.city)
  write('qiqi.voice', state.voice)
  write('qiqi.rate', state.rate)
  write('qiqi.sensitivity', state.sensitivity)
  write('qiqi.theme', state.theme)
  write('qiqi.dev', state.devMode ? '1' : '0')
  voice.setSensitivity(state.sensitivity)
  applyTheme()
  wsSend({ type: 'set_age', ageBand: state.ageBand })
  wsSend({ type: 'set_city', city: state.city })
  closeParent()
  showToast('设置已保存')
  if (!voice.mic.running && !state.sleeping) startVoice()
}

function showRest(until) {
  const end = Number(until) || (now() + 5 * 60 * 1000)
  state.restUntil = end
  els.restOverlay.hidden = false
  state.turnFinished = true
  state.turnActive = false
  voice.rest(end)
  clearInterval(state.restTimer)
  const update = () => {
    const remaining = Math.max(0, Math.ceil((end - now()) / 1000))
    const minutes = Math.floor(remaining / 60)
    const seconds = remaining % 60
    els.restCountdown.textContent = remaining > 0
      ? '休息 ' + minutes + ' 分 ' + String(seconds).padStart(2, '0') + ' 秒'
      : '休息好了，叫奇奇吧'
    if (remaining <= 0) {
      clearInterval(state.restTimer)
      state.restTimer = null
      state.restUntil = 0
      setTimeout(() => { els.restOverlay.hidden = true }, 800)
    }
  }
  update()
  state.restTimer = setInterval(update, 1000)
}

function doSleep() {
  if (state.sleeping) return
  state.sleeping = true
  state.awake = false
  state.turnActive = false
  state.turnFinished = true
  voice.sleep()
  clearWakeAck()
  tts.stop()
  audio.stop()
  try { wsSend({ type: 'interrupt' }) } catch {}
  // 睡觉的时候回答区要收起来，让躺睡的奇奇回到画面正中
  closeViewer()
  setAnswerLayout('')
  els.sleepOverlay.hidden = false
  hideMicPrompt()
  hideMicHelp()
  syncAvatar()
  applyTheme()
}

// 睡醒后回到一张白纸：不带着睡前的字幕、图片、播放器和故事选项。
function resetStageForWake() {
  state.current = null
  state.currentUser = null
  state.lastFinal = WAKE_REPLY
  state.pendingMusic = null
  state.musicTrack = null
  state.musicPaused = false
  state.musicEnded = false
  state.musicError = false
  state.storyChoice = null
  state.storyChoiceWaits = 0
  state.followupNudges = 0
  state.bargedIn = false
  state.previewing = false
  clearStoryChoices()
  closeViewer()
  if (els.finalAnswer) {
    els.finalAnswer.textContent = WAKE_REPLY
    els.finalAnswer.dataset.mode = ''
  }
  renderStageMedia()
  if (!els.drawer.hidden) renderDrawer()
}

async function doWake() {
  state.sleeping = false
  state.awake = true
  els.sleepOverlay.hidden = true
  resetStageForWake()
  syncAvatar()
  applyTheme()
  try { audio.ensure() } catch {}
  const ok = await voice.resumeFromSleep()
  if (ok) {
    hideMicPrompt()
    showToast('奇奇醒啦，说「你好，奇奇」')
  } else {
    state.micError = voice.lastMicError || '麦克风没有打开，请检查浏览器权限'
    showMicPrompt('麦克风没打开，奇奇听不见')
  }
}

function showHoldHint(label, duration) {
  if (!els.holdHint) return
  if (els.holdHintText) els.holdHintText.textContent = label || '按住不放'
  if (els.holdHintBar) {
    els.holdHintBar.style.setProperty('--hold-ms', duration + 'ms')
    els.holdHintBar.classList.remove('run')
    void els.holdHintBar.offsetWidth
    els.holdHintBar.classList.add('run')
  }
  els.holdHint.hidden = false
}

function hideHoldHint() {
  if (els.holdHint) els.holdHint.hidden = true
  if (els.holdHintBar) els.holdHintBar.classList.remove('run')
}

function bindLongPress(element, onLong, onClick, duration = 1200, holdLabel = '') {
  if (!element) return
  let timer = null
  let fired = false
  element.style.setProperty('--hold-ms', duration + 'ms')
  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
    delete element.dataset.pressing
    hideHoldHint()
  }
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return
    fired = false
    clear()
    element.dataset.pressing = '1'
    // 1.2 秒的休眠/唤醒不用提示；3 秒的家长入口必须让人知道还要按多久
    if (duration >= 2000) showHoldHint(holdLabel || '继续按住', duration)
    timer = setTimeout(() => {
      fired = true
      timer = null
      delete element.dataset.pressing
      hideHoldHint()
      try { onLong() } catch {}
    }, duration)
  })
  const finish = () => {
    clear()
    if (!fired) {
      try { onClick?.() } catch {}
    }
    fired = false
  }
  element.addEventListener('pointerup', finish)
  element.addEventListener('pointerleave', clear)
  element.addEventListener('pointercancel', clear)
  element.addEventListener('contextmenu', (event) => event.preventDefault())
}

function openDrawer() {
  els.drawer.hidden = false
  document.body.dataset.drawer = '1'
  renderDrawer()
}

function closeDrawer() {
  els.drawer.hidden = true
  delete document.body.dataset.drawer
}

function bindEvents() {
  bindLongPress(els.parentBtn, openParent, () => showToast('按住 3 秒打开家长设置'), PARENT_HOLD_MS, '按住不放，打开家长设置')
  els.muteBtn.addEventListener('click', toggleMute)
  bindLongPress(els.sleepBtn, doSleep, () => showToast('长按 1.2 秒休眠'))
  bindLongPress(els.wakeBtn, doWake, () => showToast('长按 1.2 秒唤醒'))
  els.parentClose.addEventListener('click', closeParentSheet)
  els.parentSave.addEventListener('click', saveParent)
  els.parentSheet.addEventListener('click', (event) => { if (event.target === els.parentSheet) closeParentSheet() })
  if (els.micPromptRetry) els.micPromptRetry.addEventListener('click', startVoice)
  if (els.micPromptHelp) els.micPromptHelp.addEventListener('click', () => showMicHelp(voice.lastMicError || state.micError))
  if (els.micClose) els.micClose.addEventListener('click', hideMicHelp)
  els.micRetry.addEventListener('click', startVoice)
  els.micNewTab.addEventListener('click', () => {
    try { window.open(location.href, '_blank', 'noopener') } catch {}
  })
  if (els.micNewTab) els.micNewTab.hidden = window.self === window.top
  if (els.mediaViewer) {
    els.mediaViewer.addEventListener('click', (event) => {
      if (event.target === els.mediaViewer || event.target === els.viewerBody) closeViewer()
    })
  }
  if (els.viewerClose) els.viewerClose.addEventListener('click', closeViewer)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeViewer()
  })
  els.drawerTab.addEventListener('click', openDrawer)
  els.drawerClose.addEventListener('click', closeDrawer)
  // 以前点一下音量条就进家长设置，孩子随手一碰就把设置改了
  els.volume.addEventListener('click', () => showToast('音量 ' + state.volume + '%'))
  els.volumeRange.addEventListener('input', () => setVolume(Number(els.volumeRange.value)))
  els.voicePreview.addEventListener('click', () => {
    if (state.turnActive) {
      showToast('等奇奇说完再试听')
      return
    }
    if (state.muted) {
      showToast('先取消静音再试听')
      return
    }
    const text = '你好呀，我是奇奇，我们一起玩吧。'
    try { audio.ensure() } catch {}
    tts.stop()
    audio.stop()
    state.previewing = true
    state.speaking = true
    voice.onTtsStart()
    tts.enqueue(text, { voice: els.voiceSelect.value, rate: Number(els.rateSelect.value) || 0 })
    showToast('听听这个小男孩的声音')
  })
  els.manualSend.addEventListener('click', () => {
    const text = els.manualInput.value.trim()
    if (!text) return
    els.manualInput.value = ''
    sendUserText(text)
  })
  els.typeBar.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = els.typeInput.value.trim()
    if (!text) return
    els.typeInput.value = ''
    sendUserText(text)
  })
  els.typeInput.addEventListener('keydown', (event) => {
    // 中文输入法用回车确认候选词，这时别当成发送
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    els.typeBar.requestSubmit()
  })
  els.manualInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      els.manualSend.click()
    }
  })
  els.browserListen.addEventListener('click', startBrowserListen)
  els.mascotWrap.addEventListener('click', () => {
    if (state.sleeping) return
    if (!els.drawer.hidden) closeDrawer()
    tts.stop()
    audio.stop()
    wsSend({ type: 'interrupt' })
    state.turnActive = false
    state.turnFinished = true
    state.speaking = false
    syncAvatar()
    voice.manualListen()
    showToast('我在听')
  })
  if (els.avatar) {
    for (const img of els.avatar.querySelectorAll('img')) {
      img.addEventListener('error', () => {
        els.avatar.hidden = true
        // SVG elements have no .hidden property, so toggle the attribute.
        if (els.mascotFallback) els.mascotFallback.removeAttribute('hidden')
      }, { once: true })
    }
  }
  els.stage.addEventListener('click', (event) => {
    if (event.target === els.stage && !els.drawer.hidden) closeDrawer()
  })
  window.addEventListener('online', updateNetwork)
  window.addEventListener('offline', () => { updateNetwork(); updateNetBanner() })
  window.addEventListener('online', () => { updateNetwork(); updateNetBanner() })
  // 家长在面板里动一下就重新计时，60 秒没人动才自动关
  for (const evt of ['pointerdown', 'keydown', 'input', 'change']) {
    els.parentSheet.addEventListener(evt, resetParentIdle, true)
  }
  const afterUnlock = () => {
    if (!state.pendingMusic) return
    state.musicBlocked = false
    playPendingMusic()
  }
  document.addEventListener('pointerdown', () => {
    try { audio.ensure() } catch {}
    audio.unlock().then((ok) => { if (ok) { hideSoundPrompt(); afterUnlock() } }).catch(() => {})
  }, { passive: true })
  if (els.soundPrompt) {
    const openSound = () => { audio.unlock().then((ok) => { if (ok) { hideSoundPrompt(); afterUnlock() } }).catch(() => {}) }
    els.soundPrompt.addEventListener('click', openSound)
    if (els.soundPromptBtn) els.soundPromptBtn.addEventListener('click', (event) => { event.stopPropagation(); openSound() })
  }
}

function watchScene() {
  const layers = document.querySelectorAll('.scene-layer')
  if (!layers.length) return
  let broken = false
  const fail = () => {
    if (broken) return
    broken = true
    document.body.dataset.scene = 'fallback'
  }
  for (const img of layers) {
    if (img.complete) {
      if (!img.naturalWidth) fail()
    } else {
      img.addEventListener('error', fail, { once: true })
    }
  }
}

function init() {
  bindEvents()
  document.body.dataset.mic = state.micStatus
  document.body.dataset.net = 'ok'
  applyTheme()
  syncAvatar()
  watchScene()
  updateClock()
  applyVolume()
  renderDrawer()
  updateNetwork()
  setInterval(updateClock, 10000)
  setInterval(applyTheme, 60000)
  setInterval(updateNetwork, 15000)
  connect()
  loadLines().then(updateMemoryHint).catch(() => {})
  setTimeout(autoStart, 500)
}

function exposeDebug() {
  window.__qiqi = {
    state,
    voice,
    audio,
    tts,
    setTheme(value) {
      state.theme = value
      write('qiqi.theme', value)
      applyTheme()
    },
    openParent,
    closeParent,
    openDrawer,
    closeDrawer,
    doSleep,
    doWake,
    sendUserText,
    setVoiceMode(mode) { handleVoiceState(mode) },
    setAwake(value) { state.awake = Boolean(value); renderHint() },
    renderHint,
    renderDrawer,
    renderStageMedia,
    openViewer,
    closeViewer,
    showRest,
    playMusic,
    toggleMusic,
    handleCommand,
    handleWake,
    avatar: els.avatar,
    syncAvatar,
  }
}

init()
exposeDebug()

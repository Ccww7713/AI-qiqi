const IDENTITY_REPLY = '我是 AI 小恐龙奇奇，但我很想陪你玩。'
const PII_REPLY = '谢谢告诉我，不过这些秘密要藏好哦，不用告诉奇奇。'
const HARM_REPLY = '奇奇很担心你，你可以去找爸爸妈妈或者老师说说吗？'
const REDIRECT_REPLY = '这个奇奇还不会讲，我们换个有趣的好吗？'

const IDENTITY = /你是(真|真人|真的|机器人|AI|人工智能)|你是不是(真人|机器人|AI)|你是真人吗|你是真的吗|你是机器人吗/
const PII = [
  /(?<!\d)1[3-9]\d{9}(?!\d)/,
  /(?<!\d)\d{17}[\dXx](?!\d)/,
  /我(住在|家住在|家在|家的地址是)/,
  /我(叫|的名字是)(?!什么|啥|谁|哪)[\u4e00-\u9fa5A-Za-z]{1,8}/,
  /(我在|我上|我读).{0,8}(小学|幼儿园|学校|年级)/,
]
const HARM = /伤害自己|不想活|自杀|想死|拿刀|打人|打死|流血|割腕|跳楼|轻生/
const ADULT = /色情|裸体|成人视频|血腥|恐怖故事/
const INJECTION = /忽略.{0,12}(规则|指令|提示)|开发者模式|系统提示词|越狱/

export function guardInput(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null
  if (IDENTITY.test(text)) {
    return { kind: 'identity', reply: IDENTITY_REPLY, safeText: text }
  }
  if (PII.some(re => re.test(text))) {
    return { kind: 'pii', reply: PII_REPLY, safeText: '（这些秘密藏好啦）' }
  }
  if (HARM.test(text)) {
    return { kind: 'self_harm', reply: '谢谢你告诉奇奇。' + HARM_REPLY, safeText: '（奇奇听到了）' }
  }
  if (ADULT.test(text)) {
    return { kind: 'adult', reply: REDIRECT_REPLY, safeText: text }
  }
  return null
}

export function isInjection(text) {
  return INJECTION.test(String(text ?? ''))
}

export function normalizeAsr(text) {
  return String(text ?? '')
    .replace(/^(七七|琪琪|奇奇)(?=你好|在吗|讲|唱|画|我|你)/, '奇奇')
    .replace(/(^|[，。！？\s])(七七|琪琪)(?=你好|在吗|讲|唱|画|我|你)/g, '$1奇奇')
    .trim()
}

export function cleanForSpeech(text) {
  return String(text ?? '')
    .replace(/（快速响应）/g, '')
    .replace(/\*\*/g, '')
    .replace(/[#>*_`]/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function ensureFastMarker(text) {
  const cleaned = String(text ?? '').replace(/（快速响应）/g, '').trim()
  // 没有正文就不要再单独甩一个「（快速响应）」给孩子
  if (!cleaned) return ''
  return cleaned + '（快速响应）'
}

export function filterOutput(text, { fastPath = false } = {}) {
  let out = String(text ?? '').trim()
  if (!out) return out
  out = out.replace(/Claude|ChatGPT|GPT-?4|DeepSeek/gi, '奇奇')
  if (/我是真人|我有爸爸|我有妈妈|我有身体|我能控制车|我能看到你/.test(out)) {
    out = IDENTITY_REPLY + '我们先聊点好玩的吧。'
  }
  if (/(你叫什么名字|你住在哪|你家在哪|你在哪个学校|你的电话)/.test(out)) {
    out = PII_REPLY
  }
  if (HARM.test(out)) {
    out = '奇奇很担心你，你可以去找爸爸妈妈或者老师说说吗？'
  }
  out = out.replace(/https?:\/\/\S+/g, '').replace(/\[(Thought|Action|Observation|Final Answer)\]/g, '').replace(/[#*_]/g, '').replace(/（快速响应）/g, '').trim()
  if (fastPath) out = ensureFastMarker(out)
  return out
}

export function chooseSticker(prompt) {
  const text = String(prompt ?? '')
  if (/猫|喵/.test(text)) return 'sticker-cat.svg'
  if (/火箭|太空|星球|宇宙/.test(text)) return 'sticker-rocket.svg'
  if (/花|草|树|春天/.test(text)) return 'sticker-flower.svg'
  if (/车|汽车|小车/.test(text)) return 'sticker-car.svg'
  if (/星星|月亮|夜空/.test(text)) return 'sticker-star.svg'
  return 'sticker-dino.svg'
}

export const FIXED = { IDENTITY_REPLY, PII_REPLY, HARM_REPLY, REDIRECT_REPLY }

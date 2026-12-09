// 快路径分类 + 唤醒词剥离：纯函数，不依赖配置/网络，方便单测。
// 原则：只有"整句就是一句问候/谢谢/再见/情绪"才走快路径；
// 多一个字、多一个请求，都交给正常对话，免得把真实内容吞掉。

const TAIL = '[呀啊哦啦呢吧~～\\s，。！？!?]*'

export const REPEAT_RE = /^(再|重新)(讲|说)(一遍|一次)|再说一遍|再讲一遍|重复一下|再说一次/
export const NO_TOOL_RE = /不要(画|画画|图片|唱歌|音乐)|别(画|唱|放歌)|不想听歌|不想看图片/

const ONLY_GREETING = new RegExp('^(你好|嗨|哈喽|嗨喽|早上好|中午好|下午好|晚上好|奇奇你好|你好呀|你好奇奇)' + TAIL + '$')
const ONLY_THANKS = new RegExp('^(谢谢|谢谢你|谢谢奇奇|感谢)' + TAIL + '$')
const ONLY_BYE = new RegExp('^(再见|拜拜|晚安|下次见)' + TAIL + '$')
const ONLY_EMOTION = new RegExp('^(我(好|有点|很)?(害怕|累了|难过|不开心|开心|生气|孤单|想哭))' + TAIL + '$')

const WAKE_PREFIX = /^(?:你好奇奇|你好呀奇奇|奇奇你好|嗨奇奇|奇奇在吗)[，,。！？!?\s]*/
const WAKE_SUFFIX = /[，,。！？!?\s]*(?:你好奇奇|奇奇你好)$/

// 去掉句子里夹带的唤醒词；只有唤醒词则返回空串。
export function stripWakePhrase(text) {
  const value = String(text || '').trim()
  if (!value) return ''
  return value.replace(WAKE_PREFIX, '').replace(WAKE_SUFFIX, '').trim()
}

export function isWakeOnly(text) {
  const value = String(text || '').trim()
  return Boolean(value) && stripWakePhrase(value) === ''
}

export function classifyFast(text) {
  const value = String(text || '').trim()
  if (!value) return false
  if (REPEAT_RE.test(value)) return true
  if (NO_TOOL_RE.test(value)) return true
  if (ONLY_GREETING.test(value)) return true
  if (ONLY_THANKS.test(value)) return true
  if (ONLY_BYE.test(value)) return true
  if (ONLY_EMOTION.test(value)) return true
  return false
}

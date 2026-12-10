// 唤醒词处理：纯函数，不依赖配置/网络。
// 只负责"把句子里夹带的唤醒词去掉"，不参与任何调度。

const WAKE_PREFIX = /^(?:你好奇奇|你好呀奇奇|奇奇你好|嗨奇奇|奇奇在吗)[，,。！？!?\s]*/
const WAKE_SUFFIX = /[，,。！？!?\s]*(?:你好奇奇|奇奇你好)$/

export function stripWakePhrase(text) {
  const value = String(text || '').trim()
  if (!value) return ''
  return value.replace(WAKE_PREFIX, '').replace(WAKE_SUFFIX, '').trim()
}

export function isWakeOnly(text) {
  const value = String(text || '').trim()
  return Boolean(value) && stripWakePhrase(value) === ''
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { VOICE_ERROR_TOAST, isMicProblem, classifyVoiceError } from '../public/voice-errors.js'

test('孩子屏幕上只有一句友好话术', () => {
  assert.equal(VOICE_ERROR_TOAST, '奇奇刚才没听清，再说一次好不好？')
})

test('语音链路的报错一律不给孩子看原文', () => {
  const cases = [
    '语音识别连接关闭',
    '语音识别连接失败',
    '语音识别超时',
    '语音识别不可用',
    '语音识别暂时不可用',
    '豆包 ASR 错误：{"error":"Timed out waiting for the next audio packet."}',
    '豆包 ASR 连接失败：WebSocket was closed before the connection was established',
  ]
  for (const message of cases) {
    assert.equal(classifyVoiceError(message, 'listening'), 'friendly', message)
  }
})

test('麦克风权限类仍然走"麦克风没打开"的引导', () => {
  assert.equal(classifyVoiceError('麦克风没打开，奇奇听不见', 'waking'), 'mic')
  assert.equal(classifyVoiceError('麦克风权限被拒绝了', 'listening'), 'mic')
  assert.equal(classifyVoiceError('当前页面在 iframe 里', 'waking'), 'mic')
  assert.equal(isMicProblem('麦克风被别的程序占用了'), true)
  assert.equal(isMicProblem('语音识别连接关闭'), false)
})

test('状态机已经判成 error 时，任何文案都按麦克风问题处理', () => {
  assert.equal(classifyVoiceError('随便什么', 'error'), 'mic')
})

test('空文案不炸，也给友好话术', () => {
  assert.equal(classifyVoiceError('', 'listening'), 'friendly')
  assert.equal(classifyVoiceError(undefined, 'listening'), 'friendly')
  assert.equal(classifyVoiceError(null, undefined), 'friendly')
})

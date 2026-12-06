// 语音报错该不该出现在孩子屏幕上。
// 3–5 岁看不懂"语音识别连接关闭"，技术细节只该进日志/控制台。
// 纯函数，可单测。

export const VOICE_ERROR_TOAST = '奇奇刚才没听清，再说一次好不好？'

// 麦克风/权限这一类，要引导家长去开权限，而不是说"没听清"。
const MIC = /麦克风|权限|设备|安全上下文|iframe|占用/

export function isMicProblem(text) {
  return MIC.test(String(text || ''))
}

// 除了麦克风问题，语音链路上的其它报错一律按技术问题处理：
// 豆包上游超时、连接被关、识别不可用……都只给孩子一句"没听清"。
export function classifyVoiceError(text, mode) {
  if (mode === 'error') return 'mic'
  return isMicProblem(text) ? 'mic' : 'friendly'
}

export function voiceErrorToast() {
  return VOICE_ERROR_TOAST
}

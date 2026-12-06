// 麦克风状态：主舞台不说话的时候，孩子也要知道"奇奇有没有在听我"。
// 只做判断，不碰 DOM；调用方把结果写到 body[data-mic] 上。纯函数，可单测。

// 低于这个能量基本就是底噪，不该让耳朵环亮起来。
export const MIC_FLOOR = 0.008

export const MIC_STATUSES = ['quiet', 'hearing', 'recognizing', 'lost']

export function resolveMicStatus({ mode, level, threshold, partialSeen, online } = {}) {
  // 网络没了永远优先：这时候不是"没听到"，是"听不见了"。
  if (online === false) return 'lost'
  // 睡觉/休息/思考/奇奇自己在说的时候，不该宣称"我在听"。
  if (mode === 'sleeping' || mode === 'resting' || mode === 'idle') return 'quiet'
  if (mode === 'speaking' || mode === 'thinking') return 'quiet'
  if (partialSeen) return 'recognizing'
  const value = Number(level)
  const gate = Number(threshold) > 0 ? Number(threshold) : MIC_FLOOR
  if (Number.isFinite(value) && value >= gate) return 'hearing'
  return 'quiet'
}

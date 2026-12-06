// 家长设置的入口判定。
// 3–5 岁的孩子会到处乱点，所以"打开设置"必须是一个需要刻意保持的动作；
// 这里只管时间规则，UI 负责把按住时长喂进来。纯函数，可单测。

// 家长入口：按住 3 秒才成立（原来是 1.2 秒，孩子很容易误触）。
export const PARENT_HOLD_MS = 3000

// 静音后给司机留一个反悔窗口。
export const UNDO_WINDOW_MS = 5000

// 面板没人动就自己关，免得一直挂在车机上。
export const PARENT_IDLE_CLOSE_MS = 60000

export function isGateOpen(elapsedMs) {
  const waited = Number(elapsedMs)
  if (!Number.isFinite(waited)) return false
  return waited >= PARENT_HOLD_MS
}

export function canUndo(elapsedMs, windowMs = UNDO_WINDOW_MS) {
  const waited = Number(elapsedMs)
  if (!Number.isFinite(waited) || waited < 0) return false
  const limit = Number(windowMs)
  if (!Number.isFinite(limit) || limit <= 0) return false
  return waited <= limit
}

export function shouldAutoClose(idleMs, limit = PARENT_IDLE_CLOSE_MS) {
  const idle = Number(idleMs)
  if (!Number.isFinite(idle) || idle < 0) return false
  return idle >= limit
}

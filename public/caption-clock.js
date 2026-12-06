/**
 * 字幕时钟：记住"这句话什么时候开始响"，由音频时钟来推进字幕，
 * 而不是一拿到 TTS 响应就把字幕换掉（那会比声音早一整句）。
 * 纯函数，方便单测。
 */
export function createCaptionClock({ onCaption, staleMs = 5000 } = {}) {
  let pending = []

  function push(at, text) {
    const value = String(text || '').trim()
    if (!value || !Number.isFinite(at)) return
    pending.push({ at, text: value })
    pending.sort((a, b) => a.at - b.at)
  }

  function tick(now) {
    if (!pending.length) return
    const current = Number(now)
    if (!Number.isFinite(current)) return
    // 声音解锁晚了、页面卡了一下：太旧的句子已经没人记得了，别再一股脑补出来。
    const oldest = current - staleMs / 1000
    while (pending.length && pending[0].at < oldest) pending.shift()
    while (pending.length && pending[0].at <= current) {
      const item = pending.shift()
      onCaption?.(item.text)
    }
  }

  function clear() {
    pending = []
  }

  return {
    push,
    tick,
    clear,
    get size() {
      return pending.length
    },
    get nextAt() {
      return pending.length ? pending[0].at : null
    },
  }
}

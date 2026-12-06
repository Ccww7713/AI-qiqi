// 唤醒应答："我在呀。" 这句会被麦克风自己吃回来（外放 + 回声消除不彻底），
// 一旦被当成孩子说的话，奇奇就会自己跟自己聊起来。
// 所以这里只做一件事：判断某个识别结果是不是它自己刚说的那句。纯函数，可单测。

export const WAKE_REPLY = '我在呀。'

// 唤醒后先等一下：孩子很可能一口气说完"你好奇奇，讲个故事"，
// 等他真的停下来再开口，别抢话。
export const WAKE_ACK_DELAY_MS = 900

// 只在这段时间内做回声判定：过了就是孩子真的在说话。
export const WAKE_ECHO_WINDOW_MS = 2600

const MARKS = /[\s，。！？、,.!?~～:：;；"'“”‘’…—]/g

export function stripMarks(text) {
  return String(text || '').replace(MARKS, '')
}

export function isWakeEcho(text, elapsedMs, reply = WAKE_REPLY) {
  const value = stripMarks(text)
  if (!value) return false
  const waited = Number(elapsedMs)
  if (!Number.isFinite(waited) || waited < 0 || waited > WAKE_ECHO_WINDOW_MS) return false
  const target = stripMarks(reply)
  if (!target) return false
  if (value === target) return true
  // 回声常被截断成半句（"我在呀" / "我在"），但至少要两个字才算。
  if (value.length >= 2 && target.startsWith(value)) return true
  if (value.length >= 2 && target.includes(value)) return true
  return false
}

// 谜语：把"不许瞎夸"从提示词搬到状态机（纯函数）。
export const RIDDLES = [
  { id: 'banana', q: '黄黄的，弯弯的，要剥开皮才能吃。是什么呀？', answers: ['香蕉'], hint: '它要剥皮哦。' },
  { id: 'elephant', q: '鼻子长长的，耳朵大大的，走起路来咚咚响。是谁呀？', answers: ['大象'], hint: '它的鼻子特别长。' },
  { id: 'umbrella', q: '下雨的时候打开它，晴天的时候收起来。是什么呀？', answers: ['雨伞', '伞'], hint: '下雨天才用它。' },
]

// 猜谜是"这一小段"的事，几分钟后孩子早忘了，不能拿新问题去判谜。
export const RIDDLE_TTL_MIN = 3

export function pickRiddle({ seed = 1, exclude = [] } = {}) {
  const pool = RIDDLES.filter(r => !exclude.includes(r.id))
  const list = pool.length ? pool : RIDDLES
  const index = (Math.abs(Number(seed) || 1) - 1) % list.length
  return list[index]
}

// attempts: 已经猜错的次数（不含本次）
// 规则：猜中才算中；第二次猜错才公布答案，不提前、也不在公布时夸"猜对啦"。
export function judgeRiddle({ riddleId, text, attempts = 0 }) {
  const riddle = RIDDLES.find(r => r.id === riddleId)
  if (!riddle) return { verdict: 'missing', riddleId }
  const value = String(text || '')
  if (/不知道|猜不到|是什么|告诉我|想不出/.test(value)) {
    return { verdict: 'hint', riddleId, hint: riddle.hint }
  }
  if (riddle.answers.some(a => value.includes(a))) {
    return { verdict: 'correct', riddleId, answer: riddle.answers[0] }
  }
  if (attempts + 1 >= 2) return { verdict: 'reveal', riddleId, answer: riddle.answers[0] }
  return { verdict: 'wrong', riddleId, hint: riddle.hint }
}

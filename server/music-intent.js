// "孩子想听歌"这件事要在服务端可判定、可测试：
// 1) 判定意图 → 给模型加一条硬提示，避免它不调工具就编"找到了"；
// 2) 清理 query → 模型偶尔会塞 "happy happy happy" 这种编造的英文，
//    只要能看出是编的，就退回孩子这句话里的类型（儿歌/摇篮曲/生日快乐）。
const INTENT_RE = /(想听|要听|给我听|听一首|听首|听个|听点|放一首|放首|放个|放点|来一首|来首|来点|唱一首|唱首|唱个|放歌|唱歌|听歌|放音乐|听音乐)/

const GENRES = [
  [/摇篮|睡觉|晚安|睡前/, '摇篮曲'],
  [/儿歌|童谣/, '儿歌'],
  [/生日/, '祝你生日快乐'],
]

// "你会唱歌吗""能放歌吗"是问句，不是点歌——别让它触发强制调工具。
const QUESTION_RE = /(吗|么|嘛)\s*[？?]?$|会不会|能不能|可不可以|是不是/

export function hasMusicIntent(text) {
  const value = String(text || '')
  if (QUESTION_RE.test(value)) return false
  return INTENT_RE.test(value)
}

export function musicQueryFromTurn(text) {
  const value = String(text || '')
  for (const [pattern, query] of GENRES) {
    if (pattern.test(value)) return query
  }
  return ''
}

// 返回 '' 表示"交给上层用孩子原话兜底"。
export function resolveMusicQuery(raw, turnText) {
  const query = String(raw || '').trim()
  const turn = String(turnText || '')
  if (!query) return musicQueryFromTurn(turn)
  const asciiOnly = !/[\u4e00-\u9fff]/.test(query) && /[a-z]/i.test(query)
  const mentioned = turn.toLowerCase().includes(query.toLowerCase())
  if (asciiOnly && !mentioned) return musicQueryFromTurn(turn)
  return query
}

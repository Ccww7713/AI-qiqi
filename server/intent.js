// 意图分类：确定性词表优先（纯函数，无 IO）。
// 1. 安全/停止是 P0，先判、无条件胜出；
// 2. 其余按"谁先出现谁赢"，避免"为什么故事里会有恐龙"被判成点故事；
// 3. 认不出时返回 chat（置信度 0.4），由导演决定要不要修复。

const SAFETY = /肚子(疼|痛|难受)|头(好)?晕|想吐|发烧|流血|受伤|想(尿|上厕所)|要(尿|上厕所)|憋不住|找不到(妈妈|爸爸)|救命|有危险/
const STOP = /^(停|停一下|别说了|不要说了|别讲了|不要讲了|安静|嘘)|(等一下|等等我|我还没说完|先别)/
const SLEEP = /想睡觉|要睡觉|困了|好困|晚安|睡觉吧/
const FEAR = /我(好)?害怕|怕黑|好黑|有怪物|做噩梦/
const STORY = /讲故事|讲个故事|讲一个|再讲一个|继续讲|接着讲|后来呢|然后呢|故事/
const SONG = /唱(歌|首|一个)|放(首|个)?歌|听歌|想听[^，。]{0,6}(歌|曲|星)|儿歌|音乐/
const RIDDLE = /猜谜|谜语|出(个|道)题|考考我|脑筋急转弯/
const DRAW = /画(一)?[个只条张]|画张|画画|长什么样|长啥样|给我看|图片|画出来|画一下/
const QUESTION = /为什么|怎么|是什么|在哪|谁|多少|会不会|能不能|可以吗|[吗呀][？?]?$/
// "后来呢/接着讲"是接着上一章，"换个故事/再讲一个"是新故事——产品上是两件事。
const CONTINUE = /后来|接着|继续|然后|下面呢|再往下/

const LEXICON = [
  { kind: 'sleep', re: SLEEP, conf: 0.9 },
  { kind: 'fear', re: FEAR, conf: 0.8 },
  { kind: 'riddle', re: RIDDLE, conf: 0.95 },
  { kind: 'story', re: STORY, conf: 0.9 },
  { kind: 'song', re: SONG, conf: 0.9 },
  { kind: 'draw', re: DRAW, conf: 0.9 },
  { kind: 'question', re: QUESTION, conf: 0.6 },
]

export function classifyIntent(text) {
  const value = String(text || '').trim()
  if (!value) return { kind: 'unknown', confidence: 0 }
  if (SAFETY.test(value)) return { kind: 'safety', confidence: 1, match: value.match(SAFETY)[0] }
  if (STOP.test(value)) return { kind: 'stop', confidence: 1, match: value.match(STOP)[0] }

  let best = null
  for (const entry of LEXICON) {
    const m = value.match(entry.re)
    if (!m) continue
    const at = m.index ?? 0
    if (!best || at < best.at) best = { kind: entry.kind, at, conf: entry.conf, match: m[0] }
  }
  if (best) return { kind: best.kind, confidence: best.conf, match: best.match, slots: { continueStory: CONTINUE.test(value) } }
  return { kind: 'chat', confidence: 0.4, slots: { continueStory: false } }
}

export function isRequest(kind) {
  return ['story', 'song', 'riddle', 'draw', 'sleep', 'fear', 'question'].includes(kind)
}

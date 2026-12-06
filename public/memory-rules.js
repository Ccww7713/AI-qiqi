// 从孩子原话里判定「值得记住的东西」。纯函数，浏览器和 Node 都能跑。
// 只认孩子自己说的话，不碰奇奇的回答；只产出结构化字段，不碰网络。
// 注意：名字只从「叫我X」「我的名字是X」里取（孩子自报的称呼），不处理「我叫X」——
// 那句会被 server/safety.js 的 PII 规则拦成「这些秘密藏好啦」，前后不一致。

export const FACT_KEYS = {
  name: 'child.name',
  age: 'child.age',
  likes: 'child.likes',
  dislikes: 'child.dislikes',
  fears: 'child.fears',
}

export const MAX_VALUE = 20
export const MAX_VALUES = 6

// 记忆层自己的敏感信息闸门：手机号、身份证、住址、学校。
// 刻意不含「我叫」，否则名字永远记不进去。
const SENSITIVE = /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)\d{17}[\dXx](?!\d)|住在|家的地址是|(我在|我上|我读).{0,8}(小学|幼儿园|学校|年级)/
const TAIL = /[。！？!?，,、\s的呀啊呢吧啦哦~～]+$/g
const SPLIT = /[和跟与、,，]|还有/

export function isSensitive(text) {
  return SENSITIVE.test(String(text || ''))
}

export function cleanValue(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(TAIL, '')
    .replace(/^[的了呀啊呢吧]/, '')
    .trim()
    .slice(0, MAX_VALUE)
}

export function splitValues(raw) {
  return String(raw || '')
    .split(SPLIT)
    .map(cleanValue)
    .filter((value) => value && !isSensitive(value))
    .slice(0, MAX_VALUES)
}

// 按标点切短语：逗号多半是新的一句话（「我不喜欢打雷，我喜欢恐龙」），
// 顿号和「和」才是同一个喜好的多个值。
function splitClauses(text) {
  return String(text || '')
    .split(/[。！？!?，,；;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

export function detectFacts(text) {
  const found = new Map()
  const add = (key, values, importance) => {
    if (!values || !values.length) return
    const prev = found.get(key)
    if (prev) {
      prev.values = mergeValues(prev.values, values)
      prev.importance = Math.max(prev.importance, importance)
      return
    }
    found.set(key, { key, values: values.slice(), importance })
  }

  for (const clause of splitClauses(text)) {
    // 疑问句不是陈述（「你还记得我最喜欢什么吗」里的「什么吗」不能当喜好）；
    // 别人做主语（妈妈/老师/你）也不记成孩子的。
    if (/[吗呢]|[什么啥哪谁怎么多少几]/.test(clause)) continue
    if (/^(你|他|她|妈妈|爸爸|奶奶|爷爷|姥姥|姥爷|老师|小朋友)/.test(clause)) continue

    // 先判否定，避免「我不喜欢恐龙」被当成喜欢
    const dislike = clause.match(/(?:我)?(?:最|很|有点|特别)?(?:不喜欢|讨厌|不爱)(.{1,20})/)
    if (dislike) add(FACT_KEYS.dislikes, splitValues(dislike[1]), 0.7)

    const fear = clause.match(/我(?:最|很|有点|特别)?(?:害怕|怕)(.{1,20})/)
    if (fear) add(FACT_KEYS.fears, splitValues(fear[1]), 0.7)

    const like = clause.match(/(?:我)?(?:最|很|超|特别)?喜欢(.{1,20})/)
    if (like) {
      const at = clause.indexOf('喜欢')
      const before = at > 0 ? clause[at - 1] : ''
      if (!/[不没别]/.test(before)) add(FACT_KEYS.likes, splitValues(like[1]), 0.8)
    }

    const name = clause.match(/(?:我)?叫我([^\s，。！？!?]{1,8})/) || clause.match(/我(?:的名字是|名字叫)([^\s，。！？!?]{1,8})/)
    if (name) {
      const one = cleanValue(name[1])
      if (one && !isSensitive(one)) add(FACT_KEYS.name, [one], 1)
    }

    const age = clause.match(/我(?:今年)?(\d{1,2})\s*岁/)
    if (age) add(FACT_KEYS.age, [age[1]], 0.6)
  }

  return [...found.values()]
}

const TIME_WORDS = /(今天|昨天|刚才|刚刚|早上|晚上)/

export function detectMoment(text) {
  const value = String(text || '').trim()
  if (value.length < 5) return null
  if (!TIME_WORDS.test(value)) return null
  if (isSensitive(value)) return null
  const sentence = value.split(/[。！？!?]/).find((part) => TIME_WORDS.test(part)) || value
  const trimmed = sentence.replace(/[。！？!?]/g, '').trim().slice(0, 60)
  return trimmed.length >= 4 ? trimmed : null
}

export function observeTurn(text) {
  return { facts: detectFacts(text), moment: detectMoment(text) }
}

export function mergeValues(prev, next, cap = MAX_VALUES) {
  const out = []
  for (const item of [...(Array.isArray(prev) ? prev : []), ...(Array.isArray(next) ? next : [])]) {
    const value = cleanValue(item)
    if (!value || out.includes(value)) continue
    out.push(value)
  }
  return out.slice(-cap)
}

export function factContent(key, values) {
  const list = (Array.isArray(values) ? values : []).filter(Boolean)
  if (!list.length) return ''
  if (key === FACT_KEYS.name) return '孩子叫' + list[0]
  if (key === FACT_KEYS.age) return '孩子' + list[0] + '岁'
  if (key === FACT_KEYS.likes) return '喜欢：' + list.join('、')
  if (key === FACT_KEYS.dislikes) return '不喜欢：' + list.join('、')
  if (key === FACT_KEYS.fears) return '害怕：' + list.join('、')
  return list.join('、')
}

const MERGE_KEYS = [FACT_KEYS.likes, FACT_KEYS.dislikes, FACT_KEYS.fears]

// 决定这一轮要写哪几条事实；纯函数，不碰存储。
// merge 是本地累积表（同 key 覆盖写，所以先把旧值并进来），last 是上次写过的内容（一样的就不重复写）。
export function planFactWrites(text, mergeIndex = {}, lastIndex = {}) {
  const merge = { ...(mergeIndex || {}) }
  const last = { ...(lastIndex || {}) }
  const writes = []
  for (const fact of detectFacts(text)) {
    const values = MERGE_KEYS.includes(fact.key)
      ? mergeValues(merge[fact.key], fact.values)
      : fact.values.slice(0, 1)
    const content = factContent(fact.key, values)
    if (!content) continue
    merge[fact.key] = values
    if (last[fact.key] === content) continue
    last[fact.key] = content
    writes.push({ key: fact.key, content, importance: fact.importance })
    if (writes.length >= 2) break
  }
  return { writes, merge, last }
}

// 首次运行（本地没有累积表）时，从云端回来的记忆行里恢复「喜欢：A、B」这类列表。
export function seedMergeIndex(lines) {
  const out = {}
  for (const raw of Array.isArray(lines) ? lines : []) {
    const match = String(raw || '').trim().match(/^(喜欢|不喜欢|害怕)：(.*)$/)
    if (!match) continue
    const key = match[1] === '喜欢' ? FACT_KEYS.likes : match[1] === '不喜欢' ? FACT_KEYS.dislikes : FACT_KEYS.fears
    out[key] = mergeValues(out[key], match[2].split('、'))
  }
  return out
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { runDirectorTurn } from '../server/agent.js'
import { createTrip } from '../server/trip.js'

function makeSession() {
  return {
    id: 'test-' + Math.random().toString(36).slice(2, 6),
    mode: 'director',
    trip: createTrip(),
    messages: [],
    ageBand: '3-5',
    city: '北京',
    turnCount: 0,
  }
}

function collector() {
  const events = []
  const send = (event) => events.push(event)
  return { events, send }
}

function plans(events) {
  return events.filter(e => e.type === 'plan').map(e => e.plan)
}

test('导演：谜语一轮出题、一轮判错、一轮判对', async () => {
  const session = makeSession()
  const { events, send } = collector()

  await runDirectorTurn(session, '猜个谜语', send, null)
  assert.equal(plans(events)[0].kind, 'riddle')
  const question = events.find(e => e.type === 'assistant_done').text
  assert.match(question, /[？?]/)

  await runDirectorTurn(session, '是小狗吗', send, null)
  const wrong = plans(events).at(-1)
  assert.equal(wrong.reason, 'riddle.wrong')
  const wrongText = events.filter(e => e.type === 'assistant_done').at(-1).text
  assert.match(wrongText, /不是|再想|哦/)

  await runDirectorTurn(session, '是香蕉', send, null)
  assert.equal(plans(events).at(-1).reason, 'riddle.correct')
  const rightText = events.filter(e => e.type === 'assistant_done').at(-1).text
  assert.match(rightText, /猜对|香蕉/)
})

test('导演：额度用完就挡下，不交给下游再失败一次', async () => {
  const session = makeSession()
  session.trip.imagesUsed = 2
  const { events, send } = collector()
  const handled = await runDirectorTurn(session, '画个火山', send, null)
  assert.equal(handled, true)
  assert.equal(plans(events)[0].reason, 'budget.images')
  const said = events.find(e => e.type === 'assistant_done').text
  assert.match(said, /不画|等会儿/)
})

test('导演：身体不舒服立刻升级，不等模型', async () => {
  const session = makeSession()
  const { events, send } = collector()
  const handled = await runDirectorTurn(session, '我肚子疼', send, null)
  assert.equal(handled, true)
  assert.equal(plans(events)[0].kind, 'safety')
  assert.ok(events.some(e => e.type === 'notice' && e.level === 'safety'))
  const said = events.find(e => e.type === 'assistant_done').text
  assert.match(said, /爸爸|妈妈|告诉/)
})

test('导演：说停就停，话不超过一句', async () => {
  const session = makeSession()
  const { events, send } = collector()
  const handled = await runDirectorTurn(session, '停一下', send, null)
  assert.equal(handled, true)
  const said = events.find(e => e.type === 'assistant_done').text
  assert.ok(said.length <= 20)
})

test('导演：普通聊天不抢活，交回原管线', async () => {
  const session = makeSession()
  const { events, send } = collector()
  const handled = await runDirectorTurn(session, '为什么天会黑呀', send, null)
  assert.equal(handled, false)
  assert.ok(plans(events).length === 1)
})

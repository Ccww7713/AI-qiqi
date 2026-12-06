import { randomUUID } from 'node:crypto'
import { config } from './config.js'

const TEN_MIN = 10 * 60 * 1000

export class Session {
  constructor(id) {
    this.id = id
    this.ageBand = '3-5'
    this.city = ''
    this.createdAt = Date.now()
    this.lastUserAt = 0
    this.conversationStartedAt = Date.now()
    this.restUntil = 0
    this.turnCount = 0
    this.messages = []
    this.lastFinal = ''
    this.lastFinalAt = 0
    this.turnInFlight = false
    this.abort = null
    this.ttsFallbackUntil = 0
    this.counters = { turns: [], images: [], videos: [], searches: [] }
    this.pendingVideos = new Map()
    this.currentText = ''
    this.ws = null
  }
}

export class SessionManager {
  constructor() { this.map = new Map() }
  get(id) {
    let session = this.map.get(id)
    if (!session) {
      session = new Session(id || randomUUID())
      this.map.set(session.id, session)
    }
    session.lastSeenAt = Date.now()
    return session
  }
  create() {
    const session = new Session(randomUUID())
    this.map.set(session.id, session)
    return session
  }
  sweep() {
    const now = Date.now()
    for (const [id, session] of this.map) {
      if (now - (session.lastSeenAt || session.createdAt) > 2 * 60 * 60 * 1000) this.map.delete(id)
    }
  }
}

export function prune(session, key, windowMs = TEN_MIN) {
  const now = Date.now()
  session.counters[key] = session.counters[key].filter(t => now - t < windowMs)
  return session.counters[key]
}

export function rateLimit(session, key, max) {
  const list = prune(session, key)
  if (list.length >= max) return false
  list.push(Date.now())
  return true
}

export function checkRest(session) {
  const now = Date.now()
  if (!session.lastUserAt) {
    session.conversationStartedAt = now
  } else if (now - session.lastUserAt > TEN_MIN) {
    session.conversationStartedAt = now
    session.restUntil = 0
  }
  if (session.restUntil > now) {
    return { resting: true, until: session.restUntil, justStarted: false }
  }
  if (session.restUntil && session.restUntil <= now) {
    session.restUntil = 0
    session.conversationStartedAt = now
  }
  if (now - session.conversationStartedAt >= config.restAfterMs) {
    session.restUntil = now + config.restCooldownMs
    return { resting: true, until: session.restUntil, justStarted: true }
  }
  return { resting: false, until: 0, justStarted: false }
}

export function addMessage(session, role, content) {
  session.messages.push({ role, content })
  while (session.messages.length > 20) session.messages.shift()
}

export function resetSession(session) {
  session.messages = []
  session.lastFinal = ''
  session.lastFinalAt = 0
  session.turnCount = 0
  session.conversationStartedAt = Date.now()
  session.restUntil = 0
  session.pendingVideos.clear()
  session.counters = { turns: [], images: [], videos: [], searches: [] }
}

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { LOG_DIR } from './config.js'

const FILE = join(LOG_DIR, 'app.log')
mkdirSync(LOG_DIR, { recursive: true })

function redact(value) {
  return String(value ?? '')
    .replace(/ark-[A-Za-z0-9_-]{12,}/g, 'ark-***')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-***')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '***-key-***')
}

function rotate() {
  try {
    if (statSync(FILE).size > 5 * 1024 * 1024) renameSync(FILE, FILE + '.1')
  } catch {}
}

export function log(event, fields = {}) {
  const row = { ts: new Date().toISOString(), event, ...fields }
  const line = redact(JSON.stringify(row))
  if (process.env.QI_QI_DEBUG === '1') console.log(line)
  try {
    rotate()
    appendFileSync(FILE, line + '\n')
  } catch {}
}

export function logError(event, error, fields = {}) {
  const message = error?.message || String(error)
  log(event, { ...fields, error: redact(message).slice(0, 500) })
}

// Avatar state + mouth-gate maths, kept free of the DOM so it can be unit tested.

export const AVATAR_STATES = ['idle', 'listening', 'thinking', 'speaking', 'singing', 'sleeping']

/**
 * Single source of truth for which pose Qiqi shows.
 * Later states win: sleep > music > thinking > talking > listening > idle.
 */
export function resolveAvatarState({ sleeping = false, singing = false, thinking = false, speaking = false, listening = false } = {}) {
  if (sleeping) return 'sleeping'
  if (singing) return 'singing'
  if (thinking) return 'thinking'
  if (speaking) return 'speaking'
  if (listening) return 'listening'
  return 'idle'
}

/**
 * Turns the audio envelope into open/closed mouth decisions.
 * Hysteresis (open at .1, close at .055) plus a minimum hold keeps the mouth
 * from strobing on quiet syllables; 90 ms is about two frames at 12 fps.
 */
export function createMouthGate({ openAt = 0.12, closeAt = 0.06, minHoldMs = 70 } = {}) {
  let open = false
  let since = Number.NEGATIVE_INFINITY
  return {
    get open() {
      return open
    },
    update(level, time = 0) {
      const value = Number(level) || 0
      const next = open ? value > closeAt : value > openAt
      if (next !== open && time - since >= minHoldMs) {
        open = next
        since = time
      }
      return open
    },
    reset() {
      open = false
      since = Number.NEGATIVE_INFINITY
    },
  }
}

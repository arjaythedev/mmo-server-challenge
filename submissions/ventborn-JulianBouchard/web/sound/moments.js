import { PART } from '../game/parts.js'
import { game, isMe } from '../game/state.js'
import { NOTICE_DISTANCE, distance } from '../soup/pond.js'
import { createVoice, isSilent, play, setMurk } from './mixer.js'
import { SCALE_STEPS, frequencyOf } from './sounds.js'

const MEAL_STREAK_MS = 2500
const HEARTBEAT_MARGIN = 25
const PLUCK_LOUDNESS = 0.32

let mealStreak = 0
let lastMealAt = 0
let nextPluckAt = 0
let nextHeartbeatAt = 0

export function playMeal() {
  const now = performance.now()
  const isStreak = now - lastMealAt < MEAL_STREAK_MS
  mealStreak = isStreak ? Math.min(mealStreak + 1, SCALE_STEPS.length - 1) : 0
  lastMealAt = now
  play('eat', { pitch: 2 ** (SCALE_STEPS[mealStreak] / 12) })
}

function hitSound(hit) {
  if (hit.part === PART.shell) return 'throwBack'
  if (hit.blocked) return 'block'
  return isMe(hit.on) ? 'hurt' : 'strike'
}

export function playHit(hit) {
  const involvesMe = isMe(hit.by) || isMe(hit.on)
  const nearby = { loudness: 0.8 + Math.min(0.4, hit.damage / 100), gap: 30 }
  const elsewhere = { x: hit.x, y: hit.y, gap: 90 }
  play(hitSound(hit), involvesMe ? nearby : elsewhere)
}

function playHeartbeat(now, { me, lurkers }) {
  const nearest = Math.min(...lurkers.map(lurker => distance(lurker, me)))
  if (nearest >= NOTICE_DISTANCE + HEARTBEAT_MARGIN || me.eggTicks || now <= nextHeartbeatAt) return
  nextHeartbeatAt = now + 380 + nearest * 6
  play('heart', { loudness: 1.15 - nearest / 130 })
}

function playPluck(now) {
  if (now <= nextPluckAt) return
  nextPluckAt = now + 2600 + Math.random() * 5200
  const frequency = frequencyOf(SCALE_STEPS[Math.floor(Math.random() * SCALE_STEPS.length)])
  createVoice(PLUCK_LOUDNESS).tone('sine', frequency, frequency, 2.4, 0.2)
  createVoice(PLUCK_LOUDNESS).tone('sine', frequency * 1.5, frequency * 1.5, 2, 0.08, 0.35)
}

export function playSurroundings(now) {
  if (isSilent()) return
  setMurk(game.pond ? 1 : 0)
  if (game.pond) playHeartbeat(now, game.pond)
  else if (game.me) playPluck(now)
}

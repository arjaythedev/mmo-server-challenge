import { turnRate } from './body.js'

export const EGG = 1
export const SHIELD = 2
export const BOUNCING = 4
export const POISONED = 8

export const TICK_MS = 50
const GLIDE_SLACK = 1.1
const MOST_TICKS_PER_GLIDE = 5
const STANDING_STILL = 0.1
const WALK_STEP_MS = 70
const IDLE_STEP_MS = 260

export const has = (creature, state) => (creature.state & state) > 0

export function createCreature(x, y, tick) {
  return {
    x,
    y,
    fromX: x,
    fromY: y,
    glideStart: performance.now(),
    glideMs: 1,
    face: 0,
    tick,
    moving: false,
    level: 0,
    state: 0,
  }
}

export function readFlags(creature, flags) {
  creature.level = flags & 15
  creature.state = flags >> 4
}

export function positionAt(creature, now) {
  const { x, y, fromX, fromY, glideStart, glideMs } = creature
  const progress = Math.min(1, (now - glideStart) / glideMs)
  return [fromX + (x - fromX) * progress, fromY + (y - fromY) * progress]
}

function turnTowardsCourse(creature, x, y, mostTurn) {
  const gap = Math.atan2(y - creature.y, x - creature.x) - creature.face
  const shortestGap = Math.atan2(Math.sin(gap), Math.cos(gap))
  creature.face += Math.max(-mostTurn, Math.min(mostTurn, shortestGap))
}

export function moveCreature(creature, x, y, tick, body) {
  const now = performance.now()
  const [fromX, fromY] = positionAt(creature, now)
  const ticks = tick - creature.tick
  const isMoving = Math.hypot(x - creature.x, y - creature.y) > STANDING_STILL
  if (isMoving && !has(creature, BOUNCING)) turnTowardsCourse(creature, x, y, turnRate(body) * ticks)
  creature.fromX = fromX
  creature.fromY = fromY
  creature.x = x
  creature.y = y
  creature.glideStart = now
  creature.glideMs = Math.min(MOST_TICKS_PER_GLIDE, Math.max(1, ticks)) * TICK_MS * GLIDE_SLACK
  creature.moving = isMoving
  creature.tick = tick
}

export function animationStep(now, id, isMoving) {
  const step = Math.floor(now / (isMoving ? WALK_STEP_MS : IDLE_STEP_MS))
  const offset = Number(id) || 0
  return step + offset
}

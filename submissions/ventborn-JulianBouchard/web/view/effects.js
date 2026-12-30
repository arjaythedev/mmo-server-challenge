import { CRUMBS_MS, HIT_MS, currentCrumbs, currentHits, currentShots } from '../game/effects.js'
import { canvasX, canvasY, context } from './screen.js'
import { fillSquare, outlinedText } from './shapes.js'

const CRUMBS_PER_MEAL = 6
const CRUMB_ANGLE = 1.047
const SPARKS_PER_HIT = 8
const SPARK_ANGLE = 0.785
const SHOT_SPEED = 0.32
const SHOT_TRAIL = [
  { behind: 34, size: 10 },
  { behind: 18, size: 16 },
  { behind: 0, size: 24 },
]

export function drawCrumbs(now) {
  for (const { x, y, mine, since } of currentCrumbs(now)) {
    const age = (now - since) / CRUMBS_MS
    const distance = 4 + age * (mine ? 16 : 9)
    context.globalAlpha = 1 - age
    for (let i = 0; i < CRUMBS_PER_MEAL; i++) {
      const angle = i * CRUMB_ANGLE
      fillSquare(
        Math.round(canvasX(x + Math.cos(angle) * distance)),
        Math.round(canvasY(y + Math.sin(angle) * distance)),
        6,
        mine ? '#fbe08c' : '#cf4640',
      )
    }
  }
  context.globalAlpha = 1
}

function drawShot({ x, y, angle, since }, now) {
  const distance = (now - since) * SHOT_SPEED
  const u = canvasX(x + Math.cos(angle) * distance)
  const v = canvasY(y + Math.sin(angle) * distance)
  for (const { behind, size } of SHOT_TRAIL) {
    const left = Math.round(u - Math.cos(angle) * behind - size / 2)
    const top = Math.round(v - Math.sin(angle) * behind - size / 2)
    fillSquare(left - 3, top - 3, size + 6, '#2c1a26')
    fillSquare(left, top, size, '#bfcf66')
  }
}

function hitColor({ blocked, onMe }) {
  if (blocked) return '#ead9b8'
  return onMe ? '#ff8a6a' : '#fbe08c'
}

function drawHitSparks(hit, u, v, age) {
  const distance = 10 + age * 90
  for (let i = 0; i < SPARKS_PER_HIT; i++) {
    const angle = i * SPARK_ANGLE + hit.sparkAngle
    const left = Math.round(u + Math.cos(angle) * distance - 3)
    const top = Math.round(v + Math.sin(angle) * distance - 3)
    fillSquare(left, top, 6, hitColor(hit))
  }
}

function drawDamage(hit, u, v, age) {
  context.font = `700 ${hit.blocked ? 18 : 24}px "Pixelify Sans",ui-monospace,monospace`
  context.fillStyle = hitColor(hit)
  outlinedText(hit.blocked ? `${hit.damage} blocked` : `${hit.damage}`, u, v - 20 - age * 50)
}

function drawHit(hit, now) {
  const age = (now - hit.since) / HIT_MS
  const u = canvasX(hit.x)
  const v = canvasY(hit.y)
  context.globalAlpha = 1 - age * age
  if (age < 0.4) drawHitSparks(hit, u, v, age)
  if (hit.byMe || hit.onMe) drawDamage(hit, u, v, age)
}

export function drawFight(now) {
  for (const shot of currentShots(now)) drawShot(shot, now)
  context.textAlign = 'center'
  context.lineJoin = 'round'
  context.lineWidth = 5
  context.strokeStyle = '#2c1a26'
  for (const hit of currentHits(now)) drawHit(hit, now)
  context.globalAlpha = 1
}

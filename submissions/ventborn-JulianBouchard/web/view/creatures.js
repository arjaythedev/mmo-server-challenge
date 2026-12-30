import { EGG_ART } from '../art/props.js'
import { creatureSprite } from '../art/sprites.js'
import { bodyScale, distanceToSide, partSize } from '../game/body.js'
import { BOUNCING, EGG, POISONED, SHIELD, animationStep, has, positionAt } from '../game/creature.js'
import { woundOf } from '../game/effects.js'
import { GLOWING_RARITY, RARITIES } from '../game/parts.js'
import { bodyFor } from '../game/state.js'
import { TURN, clamp } from '../math.js'
import { SCALE, canvasX, canvasY, context, distanceFromCenter, isNearScreen } from './screen.js'
import { drawCentered, fillEllipse, fillSquare, strokeCircle } from './shapes.js'

export const SIGHT = 150

const OFFSCREEN_MARGIN = 80
const FADE_WIDTH = 15
const EGG_SIZE = 84
const MARK_RADIUS = 48
const PART_REACH = 7
const LOW_HEALTH = 40

function forEachGlowingPart(creature, body, u, v, draw) {
  const scale = bodyScale(creature.level) * SCALE
  body.sides.forEach(({ strength, rarity }, side) => {
    if (rarity < GLOWING_RARITY) return
    const angle = creature.face + (side * Math.PI) / 2
    const size = partSize(strength)
    const reach = (distanceToSide(side) + PART_REACH * size) * scale
    draw({
      x: u + Math.cos(angle) * reach,
      y: v + Math.sin(angle) * reach,
      radius: (9 + 5 * size) * scale,
      side,
      rarity,
    })
  })
}

function drawGlow({ x, y, radius, side, rarity }, now) {
  const { color } = RARITIES[rarity]
  const gradient = context.createRadialGradient(x, y, 0, x, y, radius)
  gradient.addColorStop(0, color)
  gradient.addColorStop(0.55, `${color}b0`)
  gradient.addColorStop(1, `${color}00`)
  const creatureAlpha = context.globalAlpha
  context.fillStyle = gradient
  context.globalAlpha = creatureAlpha * (0.75 + 0.25 * Math.sin(now / 260 + side))
  context.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  context.globalAlpha = creatureAlpha
}

function drawSparks({ x, y, radius, rarity }, now) {
  const sparks = rarity - 1
  for (let i = 0; i < sparks; i++) {
    const angle = now / 420 + (i * TURN) / sparks
    fillSquare(
      Math.round(x + Math.cos(angle) * radius * 0.75 - 3),
      Math.round(y + Math.sin(angle) * radius * 0.75 - 3),
      6,
      RARITIES[rarity].color,
    )
  }
}

function drawEgg({ level }, u, v, now) {
  const height = EGG_SIZE * bodyScale(level)
  const width = height + Math.sin(now / 120) * 3
  drawCentered(EGG_ART, u, v, width, height)
}

function drawPoisonBubbles(u, v, radius, now) {
  for (let i = 0; i < 3; i++) {
    const angle = now / 300 + i * 2.1
    const x = Math.round(u + Math.cos(angle) * radius * 0.7)
    const y = Math.round(v + Math.sin(angle) * radius * 0.7)
    fillSquare(x, y, 6, '#a8d060')
  }
}

function drawHealthBar({ healthLeft }, u, top) {
  context.fillStyle = '#2c1a26'
  context.fillRect(u - 33, top + 1, 66, 12)
  context.fillStyle = healthLeft > LOW_HEALTH ? '#74a848' : '#cf4640'
  context.fillRect(u - 30, top + 4, Math.round((60 * healthLeft) / 100), 6)
}

export function drawCreatureMarks(creature, id, u, v, now) {
  const radius = MARK_RADIUS * bodyScale(creature.level)
  if (has(creature, SHIELD)) strokeCircle(u, v, radius + Math.sin(now / 150) * 3, 4, '#8df0d8')
  if (has(creature, POISONED)) drawPoisonBubbles(u, v, radius, now)
  const wound = woundOf(id, now)
  if (wound && !has(creature, EGG)) drawHealthBar(wound, u, v + radius)
}

function drawBrightened(sprite, u, v, width) {
  context.globalCompositeOperation = 'lighter'
  context.globalAlpha *= 0.45
  drawCentered(sprite, u, v, width)
  context.globalCompositeOperation = 'source-over'
}

export function drawCreature(creature, id, now, isMine) {
  const [x, y] = positionAt(creature, now)
  const u = Math.round(canvasX(x))
  const v = Math.round(canvasY(y))
  if (!isNearScreen(u, v, OFFSCREEN_MARGIN)) return
  const scale = bodyScale(creature.level)
  const body = bodyFor(id)
  context.globalAlpha = isMine ? 1 : clamp((SIGHT - distanceFromCenter(x, y)) / FADE_WIDTH + 0.1)
  fillEllipse(u + 7 * scale, v + 11 * scale, 25 * scale, 19 * scale, '#2c1a2650')
  if (has(creature, EGG)) {
    drawEgg(creature, u, v, now)
    context.globalAlpha = 1
    return
  }
  forEachGlowingPart(creature, body, u, v, part => drawGlow(part, now))
  const sprite = creatureSprite(creature, animationStep(now, id, creature.moving), isMine, body)
  const width = sprite.width * SCALE
  drawCentered(sprite, u, v, width)
  if (has(creature, BOUNCING)) drawBrightened(sprite, u, v, width)
  context.globalAlpha = 1
  forEachGlowingPart(creature, body, u, v, part => drawSparks(part, now))
  drawCreatureMarks(creature, id, u, v, now)
}

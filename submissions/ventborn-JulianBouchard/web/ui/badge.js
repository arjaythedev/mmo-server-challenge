import { inkedBounds } from '../art/canvas.js'
import { MATERIAL } from '../art/materials.js'
import { paintStandingCreature } from '../art/sprites.js'
import { TURN } from '../math.js'
import { EMPTY, FLASH, GOLD } from './gauge-colors.js'
import { byId } from './page.js'

const SIZE = 38
const MIDDLE = SIZE / 2 - 0.5
const FACE_RADIUS = 13.2
const RING_INNER = 13
const RING_OUTER = 18.6
const LARGEST_CREATURE = 31
const LARGEST_LEVEL = 2
const SMALLEST_LEVEL = -3
const INK = '#2c1a26'

export function paintBadgeCreature(body) {
  for (let level = LARGEST_LEVEL; level > SMALLEST_LEVEL; level--) {
    const creature = paintStandingCreature(MATERIAL.hero, level, body)
    const bounds = inkedBounds(creature)
    if (Math.hypot(bounds.width, bounds.height) <= LARGEST_CREATURE) return { creature, bounds }
  }
  const creature = paintStandingCreature(MATERIAL.hero, SMALLEST_LEVEL, body)
  return { creature, bounds: inkedBounds(creature) }
}

function isGapBetweenSteps(turn, radius, steps) {
  if (!steps) return false
  const progress = (turn * steps) % 1
  const toNearestStep = Math.min(progress, 1 - progress)
  return (toNearestStep * TURN * radius) / steps < 0.9
}

function goldShade(radius) {
  if (radius > 16.6) return GOLD.light
  if (radius > 15) return GOLD.mid
  return GOLD.dark
}

function ringColor(x, y, radius, steps, filledPart, isFlashing) {
  const turn = (Math.atan2(x - MIDDLE, MIDDLE - y) / TURN + 1) % 1
  const isRim = radius > 17.6 || radius < 14
  if (isRim || isGapBetweenSteps(turn, radius, steps)) return INK
  if (turn >= filledPart) return EMPTY
  return isFlashing ? FLASH : goldShade(radius)
}

function forEachPixel(visit) {
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) visit(x, y, Math.hypot(x - MIDDLE, y - MIDDLE))
  }
}

function soupBackdrop(x, y) {
  return y > 21 + Math.sin(x / 3) * 2 ? '#5e3038' : '#1b4656'
}

function landBackdrop(x, y) {
  return y > 23 + Math.sin(x / 4) * 2 ? '#c4a271' : '#dcc094'
}

export function drawBadge({ creature, bounds }, { steps, filledPart, isFlashing, isInSoup }) {
  const context = byId('badge').getContext('2d')
  const backdrop = isInSoup ? soupBackdrop : landBackdrop
  context.clearRect(0, 0, SIZE, SIZE)
  forEachPixel((x, y, radius) => {
    if (radius >= FACE_RADIUS) return
    context.fillStyle = backdrop(x, y)
    context.fillRect(x, y, 1, 1)
  })
  context.drawImage(
    creature,
    Math.round(SIZE / 2 - bounds.left - bounds.width / 2),
    Math.round(SIZE / 2 - bounds.top - bounds.height / 2),
  )
  forEachPixel((x, y, radius) => {
    if (radius > RING_OUTER || radius < RING_INNER) return
    context.fillStyle = ringColor(x, y, radius, steps, filledPart, isFlashing)
    context.fillRect(x, y, 1, 1)
  })
}

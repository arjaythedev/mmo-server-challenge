import { TURN } from '../math.js'
import { createCanvas, inkedBounds } from './canvas.js'
import { paintCreature } from './creature-painter.js'
import { MATERIAL } from './materials.js'

const DIRECTIONS = 24
const WALK_FRAMES = 6
const MOST_SPRITES = 3000
const PAINTS_PER_FRAME = 8
const PORTRAIT_SIZE = 56
const PORTRAIT_LEVEL = 4
const FACING_UP = -Math.PI / 2

export const SKIN_BY_DIET = [MATERIAL.newborn, MATERIAL.grazer, MATERIAL.hunter, MATERIAL.omnivore]

const sprites = new Map()
let paintsLeft = PAINTS_PER_FRAME

export function allowNewSprites() {
  paintsLeft = PAINTS_PER_FRAME
}

export function creatureSprite(creature, step, isMine, body) {
  const direction = Math.round((creature.face / TURN) * DIRECTIONS + DIRECTIONS) % DIRECTIONS
  const frame = step % WALK_FRAMES
  const key = `${isMine},${direction},${frame},${creature.level},${body.spriteKey}`
  if (!sprites.has(key)) {
    if (paintsLeft <= 0 && creature.lastSprite) return creature.lastSprite
    if (sprites.size > MOST_SPRITES) sprites.clear()
    paintsLeft--
    const skin = isMine ? MATERIAL.hero : SKIN_BY_DIET[body.diet]
    const angle = (direction / DIRECTIONS) * TURN
    const beat = (frame / WALK_FRAMES) * TURN
    sprites.set(key, paintCreature(skin, angle, beat, creature.level, body))
  }
  creature.lastSprite = sprites.get(key)
  return creature.lastSprite
}

export const paintStandingCreature = (skin, level, body) => paintCreature(skin, FACING_UP, 1, level, body)

export function portrait(body, skin = MATERIAL.hero, size = PORTRAIT_SIZE) {
  const whole = paintStandingCreature(skin, PORTRAIT_LEVEL, body)
  const bounds = inkedBounds(whole)
  const canvas = createCanvas(size, size)
  canvas
    .getContext('2d')
    .drawImage(
      whole,
      Math.round((size + 1 - bounds.width) / 2) - bounds.left,
      Math.round((size + 1 - bounds.height) / 2) - bounds.top,
    )
  return canvas
}

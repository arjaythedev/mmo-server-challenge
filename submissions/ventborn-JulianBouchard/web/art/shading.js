import { clamp } from '../math.js'
import { mix, pickFromRamp, writePixel } from './color.js'
import { INK, MATERIAL, RAMPS } from './materials.js'

const WHITE = [255, 255, 255]
const SHORE_FOAM = [255, 245, 225]
const DROP_TO_NEIGHBOUR = 1.4
const STEEPEST = 4
const HIGHLIGHT_FROM = 0.93
const SHADOW_X = 3
const SHADOW_Y = 4
const SHADOW_STRENGTH = 0.36
const GROUND_LIGHT_STEPS = 10

function heightSeenFrom(layer, index, x, y) {
  const { width, height, owners, heights } = layer
  const other = clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1)
  return owners[other] === owners[index] ? heights[other] : heights[index] - DROP_TO_NEIGHBOUR
}

function lightAt(layer, index, x, y) {
  const slopeX = clamp(
    heightSeenFrom(layer, index, x + 1, y) - heightSeenFrom(layer, index, x - 1, y),
    -STEEPEST,
    STEEPEST,
  )
  const slopeY = clamp(
    heightSeenFrom(layer, index, x, y + 1) - heightSeenFrom(layer, index, x, y - 1),
    -STEEPEST,
    STEEPEST,
  )
  const steepness = Math.hypot(slopeX, slopeY, 2)
  return clamp(0.46 + (0.58 * (slopeX * 0.5 + slopeY * 0.65)) / steepness + (0.2 * 2) / steepness)
}

function isLowerOwner(layer, index, x, y) {
  const { width, height, owners } = layer
  return x >= 0 && y >= 0 && x < width && y < height && owners[y * width + x] < owners[index]
}

function isOutline(layer, index, x, y) {
  return (
    isLowerOwner(layer, index, x + 1, y) ||
    isLowerOwner(layer, index, x - 1, y) ||
    isLowerOwner(layer, index, x, y + 1) ||
    isLowerOwner(layer, index, x, y - 1)
  )
}

function isInShadow({ width, owners }, index, x, y) {
  const casterX = x - SHADOW_X
  const casterY = y - SHADOW_Y
  return casterX >= 0 && casterY >= 0 && owners[casterY * width + casterX] > owners[index]
}

function hatchedColor(ramp, light, x, y) {
  const brightest = ramp.length - 1
  const position = light * brightest
  const hatch = ((x + y) % 4) / 4
  const threshold = light < 0.5 ? 0.15 + hatch * 0.8 : 0.5
  const step = position % 1 > threshold ? 1 : 0
  return ramp[Math.min(brightest, Math.floor(position) + step)]
}

function shapeColor(layer, index, x, y) {
  const material = layer.materials[index]
  const ramp = RAMPS[material]
  if (isOutline(layer, index, x, y)) return mix(ramp[0], INK, 0.75)
  const light = lightAt(layer, index, x, y)
  let color = hatchedColor(ramp, light, x, y)
  if (light > HIGHLIGHT_FROM && material !== MATERIAL.pupil) color = mix(color, WHITE, 0.45)
  if (isInShadow(layer, index, x, y)) color = mix(color, INK, SHADOW_STRENGTH * 0.7)
  return color
}

function groundColor(layer, index, x, y, { material, light, isEdge }) {
  const steppedLight = Math.round(clamp(light) * GROUND_LIGHT_STEPS) / GROUND_LIGHT_STEPS
  let color = pickFromRamp(RAMPS[material], steppedLight)
  if (isInShadow(layer, index, x, y)) color = mix(color, INK, SHADOW_STRENGTH)
  if (isEdge) color = mix(color, SHORE_FOAM, 0.55)
  return color
}

export function shade(layer, groundAt) {
  const { width, height, owners } = layer
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      const color =
        owners[index] > 0 ? shapeColor(layer, index, x, y) : groundColor(layer, index, x, y, groundAt(x, y))
      writePixel(pixels, index, color)
    }
  }
  return pixels
}

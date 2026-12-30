import { mix, parseHex, parseRamp, pickFromRamp, writePixel } from '../art/color.js'
import { INK } from '../art/materials.js'
import { noise, randomAt } from '../art/noise.js'
import { clamp } from '../math.js'
import { CELLS, CELL_COUNT } from './grid.js'
import { BIOME } from './landscape.js'

const RAMP_BY_BIOME = {
  [BIOME.deep]: parseRamp('143a4a 1f5566 30707c'),
  [BIOME.shallow]: parseRamp('4f8f92 6caba6 93c6b8'),
  [BIOME.flat]: parseRamp('b08c5c cfae7c e4cc9e'),
  [BIOME.moss]: parseRamp('4c6638 6f8a48 98ac62'),
  [BIOME.high]: parseRamp('6e5a5e a89488 dccfb6'),
}
const VENT_RAMP = parseRamp('5e3038 b0643e')
const VENT_CORE = parseHex('fff0a8')
const VENT_GLOW = parseHex('f0783c')
const DARK_TREE = parseHex('2c5434')
const LIGHT_TREE = parseHex('4a7440')
const WAVE_CREST = parseHex('d6ecd8')
const BEACH = parseHex('f4e6c4')
const LIGHT_STEPS = 6

function mapLight(heights, x, y) {
  const height = (column, row) => heights[clamp(row, 0, CELLS - 1) * CELLS + clamp(column, 0, CELLS - 1)]
  const slope = (height(x + 1, y) - height(x - 1, y)) * 9 + (height(x, y + 1) - height(x, y - 1)) * 12
  return clamp(0.5 + slope * 1.5 + (noise(x / 5, y / 5) - 0.5) * 0.25)
}

function biomeColor(biome, light, x, y) {
  if (biome === BIOME.shallow && randomAt(x, y >> 1) > 0.985) return WAVE_CREST
  let color = pickFromRamp(RAMP_BY_BIOME[biome], Math.round(light * LIGHT_STEPS) / LIGHT_STEPS)
  if (light < 0.34 && biome > BIOME.shallow && (x + y) % 3 === 0) color = mix(color, INK, 0.4)
  if (biome === BIOME.moss && randomAt(x >> 1, y >> 1) > 0.8) {
    color = mix(color, (x + y) % 2 ? DARK_TREE : LIGHT_TREE, 0.8)
  }
  return color
}

function borderColor(biomes, x, y) {
  if (x === 0 || y === 0) return null
  const cell = y * CELLS + x
  const here = biomes[cell]
  const left = biomes[cell - 1]
  const above = biomes[cell - CELLS]
  if (left === here && above === here) return null
  const highest = Math.max(left, above, here)
  const lowest = Math.min(left, above, here)
  if (highest === BIOME.high) return INK
  return lowest === BIOME.shallow ? BEACH : null
}

function ventColor(vents, light, x, y) {
  let color = null
  for (const vent of vents) {
    const distance = Math.hypot(x - vent.x, y - vent.y) + noise(x / 3, y / 3) * 3
    if (distance < 2.6) color = VENT_CORE
    else if (distance < 4.4) color = VENT_GLOW
    else if (distance < 10) color = pickFromRamp(VENT_RAMP, light)
  }
  return color
}

export function paintMap({ heights, biomes, vents }) {
  const pixels = new Uint8ClampedArray(CELL_COUNT * 4)
  for (let y = 0; y < CELLS; y++) {
    for (let x = 0; x < CELLS; x++) {
      const cell = y * CELLS + x
      const light = mapLight(heights, x, y)
      const color =
        ventColor(vents, light, x, y) ?? borderColor(biomes, x, y) ?? biomeColor(biomes[cell], light, x, y)
      writePixel(pixels, cell, color)
    }
  }
  return pixels
}

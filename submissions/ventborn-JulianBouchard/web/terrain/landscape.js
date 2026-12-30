import { noise, randomAt } from '../art/noise.js'
import { CELLS, CELL_COUNT } from './grid.js'

export const BIOME = { deep: 0, shallow: 1, flat: 2, moss: 3, high: 4 }

const OCTAVES = 5
const BIOME_SHARES = [0.13, 0.42, 0.58, 0.82]
const MOST_VENTS = 14
const VENT_TRIES = 20000
const VENT_MARGIN = 18
const VENT_SPACING = 72
const UNREACHED = -1

function heightAt(x, y) {
  let height = 0
  let strength = 0.5
  let frequency = 1 / 88
  for (let octave = 0; octave < OCTAVES; octave++) {
    height += strength * noise(x * frequency + 40 + octave * 17, y * frequency + 9 + octave * 31)
    strength *= 0.5
    frequency *= 2.05
  }
  return height
}

function makeHeights() {
  const heights = new Float32Array(CELL_COUNT)
  for (let y = 0; y < CELLS; y++) {
    for (let x = 0; x < CELLS; x++) heights[y * CELLS + x] = heightAt(x, y)
  }
  return heights
}

function findBiomeTops(heights) {
  const sorted = Float32Array.from(heights).sort()
  return BIOME_SHARES.map(share => sorted[Math.floor(share * CELLS * CELLS)])
}

function biomeOf(height, biomeTops) {
  const biome = biomeTops.findIndex(top => height < top)
  return biome < 0 ? BIOME.high : biome
}

function neighbours(cell) {
  const x = cell % CELLS
  const around = []
  if (x > 0) around.push(cell - 1)
  if (x < CELLS - 1) around.push(cell + 1)
  if (cell >= CELLS) around.push(cell - CELLS)
  if (cell < CELL_COUNT - CELLS) around.push(cell + CELLS)
  return around
}

function fillRegion(start, region, regions, biomes) {
  const open = [start]
  let size = 0
  regions[start] = region
  while (open.length) {
    const cell = open.pop()
    size++
    for (const next of neighbours(cell)) {
      if (regions[next] !== UNREACHED || biomes[next] === BIOME.high) continue
      regions[next] = region
      open.push(next)
    }
  }
  return size
}

function raiseSeparateRegions(biomes) {
  const regions = new Int32Array(CELL_COUNT).fill(UNREACHED)
  const sizes = []
  for (let cell = 0; cell < CELL_COUNT; cell++) {
    if (regions[cell] !== UNREACHED || biomes[cell] === BIOME.high) continue
    sizes.push(fillRegion(cell, sizes.length, regions, biomes))
  }
  const mainland = sizes.indexOf(Math.max(...sizes))
  for (let cell = 0; cell < CELL_COUNT; cell++) {
    if (regions[cell] !== mainland) biomes[cell] = BIOME.high
  }
}

function placeVents(biomes) {
  const vents = []
  const range = CELLS - VENT_MARGIN * 2
  for (let i = 0; i < VENT_TRIES && vents.length < MOST_VENTS; i++) {
    const x = VENT_MARGIN + Math.floor(randomAt(i, 3.3) * range)
    const y = VENT_MARGIN + Math.floor(randomAt(i, 8.1) * range)
    const biome = biomes[y * CELLS + x]
    const isOpenGround = biome === BIOME.flat || biome === BIOME.shallow
    if (isOpenGround && vents.every(vent => Math.hypot(vent.x - x, vent.y - y) > VENT_SPACING)) {
      vents.push({ x, y })
    }
  }
  return vents
}

export function makeLandscape() {
  const heights = makeHeights()
  const biomeTops = findBiomeTops(heights)
  const biomes = Uint8Array.from(heights, height => biomeOf(height, biomeTops))
  raiseSeparateRegions(biomes)
  return { heights, biomes, biomeTops, vents: placeVents(biomes) }
}

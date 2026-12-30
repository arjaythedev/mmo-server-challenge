import { MATERIAL } from '../art/materials.js'
import { noise } from '../art/noise.js'
import { clamp } from '../math.js'
import { CELLS, CELL_SIZE, WORLD_SIZE } from './grid.js'

export const CLIFF_CELL = '2'

const LAST_BLEND_CELL = CELLS - 1.01
const CLIFF_HEIGHT = 15
const CLIFF_SHADOW = 5
const EDGE_WIDTH = 1.5
const VENT_CORE_RADIUS = 15
const VENT_RADIUS = 78

const cellAt = position => clamp(Math.floor(position / CELL_SIZE), 0, CELLS - 1)

function smoothHeight(heights, x, y) {
  const column = clamp(x / CELL_SIZE - 0.5, 0, LAST_BLEND_CELL)
  const row = clamp(y / CELL_SIZE - 0.5, 0, LAST_BLEND_CELL)
  const left = Math.floor(column)
  const top = Math.floor(row)
  const right = column - left
  const down = row - top
  const cell = top * CELLS + left
  return (
    (heights[cell] * (1 - right) + heights[cell + 1] * right) * (1 - down) +
    (heights[cell + CELLS] * (1 - right) + heights[cell + CELLS + 1] * right) * down
  )
}

export function createGround(cells, { heights, biomeTops, vents }) {
  const [deepTop, shallowTop, flatTop] = biomeTops
  const isCliffTop = (x, y) => cells[cellAt(y) * CELLS + cellAt(x)] === CLIFF_CELL

  function cliffAt(x, y, grain) {
    const isFace = !isCliffTop(x, y + CLIFF_HEIGHT)
    if (!isFace) return { material: MATERIAL.high, light: 0.5 + grain }
    return {
      material: MATERIAL.cliff,
      light: Math.round(x) % 7 < 2 ? 0.1 : 0.6,
      isEdge: !isCliffTop(x, y + EDGE_WIDTH),
    }
  }

  function ventAt(x, y, grain) {
    for (const vent of vents) {
      const offsetX = x - vent.x * CELL_SIZE - CELL_SIZE / 2
      const offsetY = y - vent.y * CELL_SIZE - CELL_SIZE / 2
      const distance = Math.hypot(offsetX, offsetY) + (noise(x / 9, y / 9) - 0.5) * 16
      if (distance < VENT_CORE_RADIUS) return { material: MATERIAL.spot, light: 0.6 + grain * 0.5 }
      if (distance < VENT_RADIUS) {
        return { material: MATERIAL.vent, light: 0.5 + grain, isEdge: distance > VENT_RADIUS - 1 }
      }
    }
    return null
  }

  function biomeAt(x, y, grain) {
    const height = smoothHeight(heights, x, y) + (noise(x / 14, y / 14) - 0.5) * 0.006
    if (height < deepTop) return { material: MATERIAL.deep, light: 0.55 + grain * 0.8 }
    if (height < shallowTop) {
      return { material: MATERIAL.water, light: 0.5 + grain, isEdge: height > shallowTop - 0.0006 }
    }
    if (height < flatTop) return { material: MATERIAL.land, light: 0.5 + grain * 1.1 }
    return { material: MATERIAL.moss, light: 0.5 + grain }
  }

  return function groundAt(x, y) {
    if (x < 0 || y < 0 || x > WORLD_SIZE || y > WORLD_SIZE) return { material: MATERIAL.deep, light: 0.1 }
    const grain = noise(x / 16, y / 16) - 0.5
    const bend = (noise(x / 7, y / 7) - 0.5) * 6
    if (isCliffTop(x + bend, y + bend)) return cliffAt(x + bend, y + bend, grain)
    if (isCliffTop(x + bend, y + bend - CLIFF_SHADOW)) return { material: MATERIAL.land, light: 0.05 }
    return ventAt(x, y, grain) ?? biomeAt(x, y, grain)
  }
}

import { Layer } from '../art/layer.js'
import { MATERIAL } from '../art/materials.js'
import { randomAt } from '../art/noise.js'
import { paintPlant } from '../art/plant.js'
import { shade } from '../art/shading.js'
import { TILE_SIZE } from './grid.js'

const OVERLAP = 12
const PLANT_SPACING = 64
const PLANT_REACH = 20
const PLANT_CHANCE = { [MATERIAL.moss]: 0.95, [MATERIAL.water]: 0.3, [MATERIAL.land]: 0.35 }

function paintPlants(layer, left, top, groundAt) {
  const firstRow = Math.floor((top - PLANT_REACH) / PLANT_SPACING)
  const lastRow = (top + layer.height + PLANT_REACH) / PLANT_SPACING
  const firstColumn = Math.floor((left - PLANT_REACH) / PLANT_SPACING)
  const lastColumn = (left + layer.width + PLANT_REACH) / PLANT_SPACING
  for (let row = firstRow; row <= lastRow; row++) {
    for (let column = firstColumn; column <= lastColumn; column++) {
      const x = (column + randomAt(column, row)) * PLANT_SPACING
      const y = (row + randomAt(row + 7, column)) * PLANT_SPACING
      const { material } = groundAt(x, y)
      if (randomAt(column + 31, row + 5) >= (PLANT_CHANCE[material] ?? 0)) continue
      const radius = (material === MATERIAL.moss ? 13 : 8) + Math.abs(column % 3) * 2
      paintPlant(layer, x - left, y - top, radius, Math.abs(column * 7 + row))
    }
  }
}

function cropOverlap(pixels, size) {
  const tile = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4)
  for (let y = 0; y < TILE_SIZE; y++) {
    const start = ((y + OVERLAP) * size + OVERLAP) * 4
    tile.set(pixels.subarray(start, start + TILE_SIZE * 4), y * TILE_SIZE * 4)
  }
  return tile
}

export function paintTile(column, row, groundAt) {
  const size = TILE_SIZE + OVERLAP * 2
  const left = column * TILE_SIZE - OVERLAP
  const top = row * TILE_SIZE - OVERLAP
  const layer = new Layer(size, size)
  paintPlants(layer, left, top, groundAt)
  const pixels = shade(layer, (x, y) => groundAt(x + left, y + top))
  return cropOverlap(pixels, size)
}

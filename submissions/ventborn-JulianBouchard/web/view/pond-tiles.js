import { canvasFromPixels } from '../art/canvas.js'
import { Layer } from '../art/layer.js'
import { MATERIAL } from '../art/materials.js'
import { noise } from '../art/noise.js'
import { shade } from '../art/shading.js'
import { POND_HEIGHT, POND_WIDTH } from '../soup/pond.js'
import { TILE_SIZE } from '../terrain/grid.js'
import { drawTile, forEachVisibleTile } from './tiles.js'

const tiles = new Map()

export const forgetPondTiles = () => tiles.clear()

function pondGroundAt(x, y) {
  if (x < 0 || y < 0 || x > POND_WIDTH || y > POND_HEIGHT) return { material: MATERIAL.deep, light: 0.1 }
  const grain = (noise(x / 14 + 50, y / 14 + 50) - 0.5) * 1.2
  const isWarm = noise(x / 60 + 9, y / 60 + 9) > 0.62
  if (isWarm) return { material: MATERIAL.vent, light: 0.45 + grain }
  return { material: MATERIAL.deep, light: 0.5 + grain }
}

function paintPondTile(column, row) {
  const left = column * TILE_SIZE
  const top = row * TILE_SIZE
  const pixels = shade(new Layer(TILE_SIZE, TILE_SIZE), (x, y) => pondGroundAt(x + left, y + top))
  return canvasFromPixels(pixels, TILE_SIZE, TILE_SIZE)
}

export function drawPond() {
  let hasPainted = false
  forEachVisibleTile(0, (column, row) => {
    const key = `${column},${row}`
    if (!tiles.has(key) && !hasPainted) {
      tiles.set(key, paintPondTile(column, row))
      hasPainted = true
    }
    if (tiles.has(key)) drawTile(tiles.get(key), column, row)
  })
}

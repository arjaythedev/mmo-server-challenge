import { canvasFromPixels } from '../art/canvas.js'
import { CELLS, TILE_SIZE } from '../terrain/grid.js'
import { camera } from './screen.js'
import { drawTile, forEachVisibleTile } from './tiles.js'

const PRELOAD_MARGIN = 80
const MOST_TILES = 160
const KEEP_DISTANCE = 1100

const painter = new Worker(new URL('../terrain/painter.js', import.meta.url), { type: 'module' })
const tiles = new Map()
let mapImage = null

export const terrainMap = () => mapImage
const tileKey = (column, row) => `${column},${row}`

painter.onmessage = ({ data: { map, column, row, pixels } }) => {
  if (map) mapImage = canvasFromPixels(map, CELLS, CELLS)
  else tiles.get(tileKey(column, row)).image = canvasFromPixels(pixels, TILE_SIZE, TILE_SIZE)
}

function requestTile(column, row) {
  const tile = { column, row, image: null }
  tiles.set(tileKey(column, row), tile)
  painter.postMessage({ column, row })
  return tile
}

function forgetDistantTiles() {
  for (const [key, { column, row, image }] of tiles) {
    const distance = Math.hypot(column * TILE_SIZE - camera.left, row * TILE_SIZE - camera.top)
    if (image && distance > KEEP_DISTANCE) tiles.delete(key)
  }
}

export function drawTerrain() {
  forEachVisibleTile(PRELOAD_MARGIN, (column, row) => {
    const { image } = tiles.get(tileKey(column, row)) ?? requestTile(column, row)
    if (image) drawTile(image, column, row)
  })
  if (tiles.size > MOST_TILES) forgetDistantTiles()
}

import { TILE_SIZE } from '../terrain/grid.js'
import { SCALE, camera, canvasX, canvasY, context } from './screen.js'

export function drawTile(image, column, row) {
  context.drawImage(
    image,
    Math.round(canvasX(column * TILE_SIZE)),
    Math.round(canvasY(row * TILE_SIZE)),
    TILE_SIZE * SCALE,
    TILE_SIZE * SCALE,
  )
}

export function forEachVisibleTile(margin, visit) {
  const { left, top, width, height } = camera
  const firstColumn = Math.floor((left - margin) / TILE_SIZE)
  const firstRow = Math.floor((top - margin) / TILE_SIZE)
  for (let row = firstRow; row * TILE_SIZE < top + height + margin; row++) {
    for (let column = firstColumn; column * TILE_SIZE < left + width + margin; column++) visit(column, row)
  }
}

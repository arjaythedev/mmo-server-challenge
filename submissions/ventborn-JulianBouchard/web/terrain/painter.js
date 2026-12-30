import { CELLS, CELL_COUNT } from './grid.js'
import { CLIFF_CELL, createGround } from './ground.js'
import { BIOME, makeLandscape } from './landscape.js'
import { paintMap } from './map-image.js'
import { paintTile } from './tile.js'

async function loadCells() {
  const response = await fetch('/data/terrain.txt')
  const lines = (await response.text()).split('\n')
  return lines.filter(line => line.length === CELLS).join('')
}

function lowerWalkableHighlands(biomes, cells) {
  for (let cell = 0; cell < CELL_COUNT; cell++) {
    if (biomes[cell] === BIOME.high && cells[cell] !== CLIFF_CELL) biomes[cell] = BIOME.flat
  }
}

async function prepareGround() {
  const cells = await loadCells()
  const landscape = makeLandscape()
  lowerWalkableHighlands(landscape.biomes, cells)
  const map = paintMap(landscape)
  postMessage({ map }, [map.buffer])
  return createGround(cells, landscape)
}

const groundReady = prepareGround()

addEventListener('message', async ({ data: { column, row } }) => {
  const pixels = paintTile(column, row, await groundReady)
  postMessage({ column, row, pixels }, [pixels.buffer])
})

import { MATERIAL } from './materials.js'

const PETAL_TURN = 6.283

export function paintPlant(layer, x, y, radius, seed) {
  const owner = layer.newOwner()
  const petals = 6 + (seed % 3)
  for (let i = 0; i < petals; i++) {
    const angle = (i / petals) * PETAL_TURN + seed + Math.sin(seed) * 0.08
    const tip = [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, radius * 0.24]
    layer.capsule(owner, MATERIAL.plant, [x, y, radius * 0.3], tip)
  }
  layer.ball(owner, MATERIAL.spot, [x, y, radius * 0.28], 12)
}

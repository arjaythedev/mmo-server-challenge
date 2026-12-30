import { TURN } from '../math.js'
import { cutOut } from './canvas.js'
import { Layer } from './layer.js'
import { MATERIAL } from './materials.js'

const OWNER = 1
const LURKER_SIZE = 64
export const LURKER_FRAMES = 6

function drawProp(size, paint) {
  const layer = new Layer(size, size)
  paint(layer)
  return cutOut(layer)
}

export const FRUIT_ART = drawProp(14, layer => {
  layer.capsule(OWNER, MATERIAL.hunter, [6, 8, 3.6], [8, 8, 3.6])
  layer.capsule(OWNER, MATERIAL.plant, [7, 4, 1.2], [10, 2, 0.9], 8)
  layer.ball(OWNER, MATERIAL.bone, [5.5, 6.5, 0.8], 12)
})

export const MEAT_ART = drawProp(16, layer => {
  layer.capsule(OWNER, MATERIAL.flesh, [5, 9, 3.4], [10, 7, 3])
  layer.capsule(OWNER, MATERIAL.bone, [11, 6, 1.4], [14, 4, 1.2], 6)
})

export const EGG_ART = drawProp(32, layer => {
  layer.capsule(OWNER, MATERIAL.egg, [16, 19, 9], [16, 12, 6.5])
  layer.ball(OWNER, MATERIAL.spot, [12, 14, 1.5], 14)
  layer.ball(OWNER, MATERIAL.spot, [19, 18, 1.5], 14)
  layer.ball(OWNER, MATERIAL.spot, [14, 22, 1.5], 14)
})

export const PLANKTON_ART = drawProp(16, layer => {
  layer.ball(OWNER, MATERIAL.plant, [5, 9, 3])
  layer.ball(OWNER, MATERIAL.plant, [10, 9, 3])
  layer.ball(OWNER, MATERIAL.plant, [8, 5, 3])
})

function drawLurker(frame) {
  const beat = (frame / LURKER_FRAMES) * TURN
  const middle = LURKER_SIZE / 2
  const place = (x, y, radius) => [middle + x, middle + y, radius]
  return drawProp(LURKER_SIZE, layer => {
    layer.limb(OWNER, MATERIAL.hunter, [
      place(8, 0, 7),
      place(-3, 0, 8),
      place(-13, Math.sin(beat) * 3, 4),
      place(-22, Math.sin(beat - 1) * 6, 1),
    ])
    for (const side of [-1, 1]) {
      layer.capsule(OWNER, MATERIAL.bone, place(12, 3 * side, 1.8), place(18, side, 0.7), 9)
      layer.ball(OWNER, MATERIAL.flesh, place(8, 5 * side, 2), 26)
    }
  })
}

export const LURKER_ART = Array.from({ length: LURKER_FRAMES }, (_, frame) => drawLurker(frame))

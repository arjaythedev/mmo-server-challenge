import { bodyScale } from '../game/body.js'
import { cutOut } from './canvas.js'
import { Layer } from './layer.js'
import { MATERIAL } from './materials.js'
import { paintParts } from './part-painter.js'

const OWNER = 1
const BOTH_SIDES = [-1, 1]
const BARE_REACH = 26
const ARMED_REACH = 46
const THINNEST = 0.7
const SIXTH_TURN = 1.047
const HALF_TURN = 3.1

function createPen(size, scale, angle) {
  const layer = new Layer(size, size)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const place = ([x, y, radius]) => [
    size / 2 + (x * cos - y * sin) * scale,
    size / 2 + (x * sin + y * cos) * scale,
    Math.max(THINNEST, radius * scale),
  ]
  return {
    layer,
    limb: (material, circles, lift = 0) => layer.limb(OWNER, material, circles.map(place), lift),
    ball: (material, circle, lift = 0) => layer.ball(OWNER, material, place(circle), lift),
  }
}

function paintFeelers(pen, skin, beat) {
  for (let i = 0; i < 6; i++) {
    const angle = i * SIXTH_TURN + 0.5
    const root = [Math.cos(angle) * 6, Math.sin(angle) * 6, 1.3]
    const tip = [Math.cos(angle) * (10 + Math.sin(beat + i)), Math.sin(angle) * 10, 0.7]
    pen.limb(skin, [root, tip], -6)
  }
}

function paintTails(pen, skin, beat, extraTails) {
  for (let i = 0; i <= extraTails; i++) {
    const y = (i - extraTails / 2) * 4.5
    pen.limb(skin, [
      [-7, y, 2],
      [-13, y * 1.3 + Math.sin(beat + i) * 3, 1.6],
      [-19, y * 1.6 + Math.sin(beat + i - 1) * 4, 0.8],
    ])
  }
}

function paintTeeth(pen, pairs) {
  for (let i = 0; i < pairs; i++) {
    for (const side of BOTH_SIDES) {
      const root = [9, side * (1 + i * 2.2), 1.5]
      const tip = [14, side * (1 + i * 1.5), 0.6]
      pen.limb(MATERIAL.bone, [root, tip], 12)
    }
  }
}

function paintSkinPlates(pen, thickness) {
  const plates = 4 + thickness * 2
  const radius = 1.3 + thickness * 0.4
  for (let i = 0; i < plates; i++) {
    const angle = 0.8 + (i * 4.7) / (plates - 1)
    const inner = [Math.cos(angle) * 8, Math.sin(angle) * 7, radius]
    const outer = [Math.cos(angle) * 9, Math.sin(angle) * 8, radius]
    pen.limb(MATERIAL.shell, [inner, outer], 10)
  }
}

function paintArms(pen, skin, beat) {
  for (const side of BOTH_SIDES) {
    pen.limb(
      skin,
      [
        [3, 4 * side, 2.8],
        [-4, (11 + Math.sin(beat) * 2) * side, 1.9],
        [-10, (12 + Math.sin(beat - 1) * 2) * side, 0.8],
      ],
      -6,
    )
  }
}

function paintLegs(pen, skin, beat) {
  for (const [pair, x] of [5, 0, -5].entries()) {
    for (const side of BOTH_SIDES) {
      const stride = Math.sin(beat + pair * 2 + (side > 0 ? HALF_TURN : 0)) * 2.5
      pen.limb(
        skin,
        [
          [x, 4 * side, 2],
          [x + 1 + stride, 9 * side, 1.6],
          [x - 1 + stride * 1.4, 14 * side, 1],
        ],
        -9,
      )
    }
  }
}

function paintTorso(pen, skin, body) {
  const newbornTorso = [
    [3, 0, 7],
    [-3, 0, 7],
  ]
  const grownTorso = [
    [4, 0, 6.5],
    [-2, 0, 7.5],
    [-8, 0, 5],
  ]
  pen.limb(skin, body.diet ? grownTorso : newbornTorso)
}

function backSpots(body) {
  if (body.power) return [1, -4, -9]
  if (body.diet) return [-1, -6]
  return [-3]
}

function paintEyes(pen, eyesight) {
  const size = 1 + eyesight * 0.2
  for (const side of BOTH_SIDES) {
    pen.ball(MATERIAL.bone, [6, 3.6 * side, 2.4 * size], 20)
    pen.ball(MATERIAL.pupil, [7.2, 3.6 * side, 1.2 * size], 30)
  }
}

export function paintCreature(skin, angle, beat, level, body) {
  const scale = bodyScale(level)
  const size = Math.ceil((body.hasParts ? ARMED_REACH : BARE_REACH) * scale) * 2
  const pen = createPen(size, scale, angle)
  const [tail, teeth, thickSkin, eyes] = body.traits
  if (!body.diet) paintFeelers(pen, skin, beat)
  paintTails(pen, skin, beat, tail)
  paintTeeth(pen, teeth)
  if (thickSkin) paintSkinPlates(pen, thickSkin)
  if (body.diet) paintArms(pen, skin, beat)
  if (body.power) paintLegs(pen, skin, beat)
  paintParts(pen, body.sides, skin, beat)
  paintTorso(pen, skin, body)
  for (const x of backSpots(body)) pen.ball(MATERIAL.spot, [x, 0, 1.5], 12)
  paintEyes(pen, eyes)
  return cutOut(pen.layer)
}

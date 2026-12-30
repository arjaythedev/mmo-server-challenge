import { distanceToSide, partSize } from '../game/body.js'
import { PART } from '../game/parts.js'
import { MATERIAL } from './materials.js'

function penOnSide(pen, side, strength) {
  const outX = Math.round(Math.cos((side * Math.PI) / 2))
  const outY = Math.round(Math.sin((side * Math.PI) / 2))
  const root = distanceToSide(side)
  const size = partSize(strength)
  const place = ([x, y, radius]) => [
    outX * (root + x * size) - outY * y * size,
    outY * (root + x * size) + outX * y * size,
    radius * size,
  ]
  return {
    limb: (material, circles, lift) => pen.limb(material, circles.map(place), lift),
    ball: (material, circle, lift) => pen.ball(material, place(circle), lift),
  }
}

function paintJaw(pen) {
  for (const half of [-1, 1]) {
    pen.limb(
      MATERIAL.bone,
      [
        [0, 4 * half, 2.4],
        [7, 6 * half, 1.9],
        [13, 2 * half, 0.8],
      ],
      8,
    )
  }
}

function paintStinger(pen, { skin, beat }) {
  pen.limb(
    skin,
    [
      [0, 0, 3],
      [6, Math.sin(beat) * 2, 2.4],
      [11, 0, 1.8],
    ],
    4,
  )
  pen.limb(
    MATERIAL.bone,
    [
      [12, 0, 1.8],
      [17, 0, 0.7],
    ],
    8,
  )
}

function paintShell(pen) {
  for (const y of [-6, 0, 6]) {
    pen.limb(
      MATERIAL.shell,
      [
        [-4, y, 4.4],
        [3 - Math.abs(y) / 4, y * 1.15, 3.6],
      ],
      12,
    )
  }
}

function paintSpines(pen) {
  for (const y of [-7, -2.4, 2.4, 7]) {
    pen.limb(
      MATERIAL.bone,
      [
        [-1, y, 1.9],
        [8, y * 1.35, 0.6],
      ],
      6,
    )
  }
}

function paintSpitter(pen, { skin }) {
  pen.limb(
    skin,
    [
      [-1, 0, 4.5],
      [6, 0, 3.6],
      [11, 0, 3],
    ],
    6,
  )
  pen.ball(MATERIAL.pupil, [13, 0, 1.8], 24)
}

function paintFin(pen, { beat }) {
  for (const ray of [-1, 0, 1]) {
    pen.limb(
      MATERIAL.plant,
      [
        [0, ray * 3, 2.2],
        [9, ray * (7 + Math.sin(beat)), 1.7],
      ],
      2,
    )
  }
}

const PART_PAINTERS = {
  [PART.jaw]: paintJaw,
  [PART.stinger]: paintStinger,
  [PART.shell]: paintShell,
  [PART.spines]: paintSpines,
  [PART.spitter]: paintSpitter,
  [PART.fin]: paintFin,
}

export function paintParts(pen, sides, skin, beat) {
  sides.forEach(({ kind, strength }, side) => {
    if (kind) PART_PAINTERS[kind](penOnSide(pen, side, strength), { skin, beat })
  })
}

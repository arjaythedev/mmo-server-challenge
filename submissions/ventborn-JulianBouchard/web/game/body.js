import { PART } from './parts.js'
import { TRAIT } from './traits.js'

const STRONGEST_LOOK = 5
const EMPTY_SIDE = { kind: 0, strength: 0, rarity: 0 }
export const NO_PARTS = [EMPTY_SIDE, EMPTY_SIDE, EMPTY_SIDE, EMPTY_SIDE]

export const partSize = strength => 1 + 0.4 * Math.sqrt(Math.max(0, Math.min(STRONGEST_LOOK, strength) - 1))
export const bodyScale = level => 0.6 + 0.13 * level
export const distanceToSide = side => (side % 2 ? 5 : 8)

function spriteKeyOf(sides, diet, power, traits) {
  const looks = sides.map(({ kind, strength }) => kind && `${kind}:${Math.round(partSize(strength) * 10)}`)
  return `${diet}${power ? 1 : 0}${traits.join('')};${looks.join()}`
}

export function createBody({ sides = NO_PARTS, diet = 0, power = 0, traits = [0, 0, 0, 0], life = 0 }) {
  return {
    sides,
    diet,
    power,
    traits,
    life,
    hasParts: sides.some(side => side.kind),
    spriteKey: spriteKeyOf(sides, diet, power, traits),
  }
}

export const replaceSide = (sides, index, side) => sides.map((old, i) => (i === index ? side : old))

export function turnRate({ sides, traits }) {
  const fins = sides.filter(side => side.kind === PART.fin).length
  return ((24 + 7 * fins + 4 * traits[TRAIT.tail]) * Math.PI) / 180
}

import { portrait } from '../art/sprites.js'
import { createBody, replaceSide } from '../game/body.js'
import { GLOWING_RARITY, PART, PARTS, RARITIES, SIDE_NAMES } from '../game/parts.js'

const BUMP_WEAPONS = [PART.jaw, PART.stinger, PART.spines]
const STACKING = 0.35
const THROW_AWAY_KEY = 3
const UNDO_KEY = 5

const openSidesFor = part => [0, 1, 2, 3].filter(side => (part.openSides >> side) & 1)
const firstWord = text => text.split(' ')[0]

function effectText({ kind, changes }, side) {
  const { before, after } = changes[side]
  const { effectText: describe } = PARTS[kind]
  if (!before || before === after) return describe(after)
  return `${firstWord(describe(before))} → ${describe(after)}`
}

function glowText({ kind, rarity }, worn) {
  if (rarity < GLOWING_RARITY || worn.rarity >= rarity) return ''
  return `. ${PARTS[kind].glowTexts[rarity - GLOWING_RARITY]}`
}

function weakensOthers(part, worn, sides) {
  if (worn.kind || !BUMP_WEAPONS.includes(part.kind)) return false
  return sides.some(({ kind }) => BUMP_WEAPONS.includes(kind))
}

function portraitWearing(part, side, body) {
  const worn = body.sides[side]
  const strength = worn.kind ? worn.strength + (STACKING * part.percent) / 100 : part.percent / 100
  const sides = replaceSide(body.sides, side, { kind: part.kind, strength, rarity: part.rarity })
  return portrait(createBody({ ...body, sides }))
}

function partChoice(part, key, body, act) {
  const openSides = openSidesFor(part)
  const side = openSides.find(open => body.sides[open].kind) ?? openSides[0]
  const { name, text } = PARTS[part.kind]
  const rarity = RARITIES[part.rarity]
  return {
    key,
    title: `${rarity.name} ${name}`,
    text: `${text}. ${effectText(part, side)}${glowText(part, body.sides[side])}`,
    picture: portraitWearing(part, side, body),
    borderColor: rarity.color,
    titleColor: rarity.color,
    act,
  }
}

function throwAwayChoice(isFullyGrown, act) {
  const words = isFullyGrown
    ? { title: 'Throw it away', text: 'Makes room for new DNA. Eating no longer makes you bigger' }
    : { title: 'Digest it', text: 'No part, but you grow by 6 food' }
  return { key: THROW_AWAY_KEY, ...words, act }
}

export function choosePartCard(offer, body, isFullyGrown, { pick, throwAway }) {
  return {
    title: 'New DNA. Choose a part',
    choices: [
      ...offer.map((part, i) => partChoice(part, i + 1, body, () => pick(i))),
      throwAwayChoice(isFullyGrown, throwAway),
    ],
  }
}

function sideChoice(part, side, body, act) {
  const worn = body.sides[side]
  const { color } = RARITIES[part.rarity]
  const change = worn.kind ? 'Stronger' : 'New part'
  const warning = weakensOthers(part, worn, body.sides) ? '. Your other weapons hit weaker' : ''
  return {
    key: side + 1,
    title: SIDE_NAMES[side],
    text: `${change}: ${effectText(part, side)}${glowText(part, worn)}${warning}`,
    picture: portraitWearing(part, side, body),
    borderColor: color,
    titleColor: color,
    act,
  }
}

export function chooseSideCard(part, body, { place, undo }) {
  return {
    title: `Where does the ${PARTS[part.kind].name} go? It stays for life`,
    choices: [
      ...openSidesFor(part).map(side => sideChoice(part, side, body, () => place(side))),
      { key: UNDO_KEY, title: 'Undo', text: 'Pick the other part', act: undo },
    ],
  }
}

import { portrait } from '../art/sprites.js'
import { NO_PARTS, createBody, replaceSide } from '../game/body.js'
import { EGG, has } from '../game/creature.js'
import { GLOWING_RARITY, PARTS, RARITIES, SIDE_NAMES } from '../game/parts.js'
import { TOP_LEVEL, bodyFor, game } from '../game/state.js'
import { hideCard, showCard } from './card.js'
import { forgetDueCard, refreshDueCard } from './due-card.js'

const NO_KEPT_SIDE = 4
const NOT_YET_KEY = 5

const halved = strength => 1 + (strength - 1) / 2

export function canLayEgg() {
  const { me, pond, isLayingEgg } = game
  return me !== null && !pond && !isLayingEgg && me.level === TOP_LEVEL && !has(me, EGG)
}

function closeNest() {
  game.isLayingEgg = false
  hideCard()
  forgetDueCard()
  refreshDueCard()
}

function layEgg(keptSide) {
  closeNest()
  game.link.layEgg(keptSide)
}

function keepChoice({ kind, strength, rarity }, side) {
  const keptStrength = halved(strength)
  const glow = rarity >= GLOWING_RARITY ? '. Keeps its glow' : ''
  const keptSides = replaceSide(NO_PARTS, side, { kind, strength: keptStrength, rarity })
  return {
    key: side + 1,
    title: `${RARITIES[rarity].name} ${PARTS[kind].name}`,
    text: `${SIDE_NAMES[side]}. Now ${strength.toFixed(1)}x strong, starts at ${keptStrength.toFixed(1)}x${glow}`,
    picture: portrait(createBody({ sides: keptSides })),
    borderColor: RARITIES[rarity].color,
    act: () => layEgg(side),
  }
}

export function openNest() {
  if (!canLayEgg()) return
  const { sides } = bodyFor(game.me.id)
  const wornSides = [0, 1, 2, 3].filter(side => sides[side].kind)
  const choices = wornSides.map(side => keepChoice(sides[side], side))
  if (!choices.length) {
    choices.push({
      key: 1,
      title: 'Lay it',
      text: 'You have no part to pass on',
      act: () => layEgg(NO_KEPT_SIDE),
    })
  }
  choices.push({ key: NOT_YET_KEY, title: 'Not yet', text: 'Keep this life', act: closeNest })
  game.isLayingEgg = true
  showCard({
    title:
      'Lay your egg and start a new life in the soup. Which one part does it keep? Everything else ends here',
    choices,
    isMilestone: true,
  })
}

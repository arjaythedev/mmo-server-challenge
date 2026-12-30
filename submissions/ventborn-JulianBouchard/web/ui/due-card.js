import { bodyFor, game } from '../game/state.js'
import { hideCard, showCard } from './card.js'
import { leapCard } from './leap-card.js'
import { choosePartCard, chooseSideCard } from './part-card.js'

const THROW_AWAY = 2
const ANY_SIDE = 0

let pickedIndex = null
let shownKey = ''

export function forgetDueCard() {
  pickedIndex = null
  shownKey = ''
}

function pick(index) {
  pickedIndex = index
  refreshDueCard()
}

function place(side) {
  const index = pickedIndex
  pickedIndex = null
  game.link.choosePart(index, side)
}

function partCard({ offer, from, to }, body) {
  if (pickedIndex === null) {
    return choosePartCard(offer, body, to === from, {
      pick,
      throwAway: () => game.link.choosePart(THROW_AWAY, ANY_SIDE),
    })
  }
  return chooseSideCard(offer[pickedIndex], body, { place, undo: () => pick(null) })
}

export function refreshDueCard() {
  const { me, meal, pond, isLayingEgg } = game
  if (!me || !meal || pond || isLayingEgg) return
  const body = bodyFor(me.id)
  const key = JSON.stringify([meal.leap, meal.offer, body.sides, body.diet, pickedIndex])
  if (key === shownKey) return
  shownKey = key
  if (meal.leap) {
    showCard(leapCard(meal.leap, body, choice => game.link.leap(choice)))
  } else if (meal.offer.length) {
    showCard(partCard(meal, body))
  } else {
    pickedIndex = null
    hideCard()
  }
}

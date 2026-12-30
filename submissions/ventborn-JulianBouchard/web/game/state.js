import { createBody } from './body.js'

export const TOP_LEVEL = 9
export const SOUP_BODY = 'soup'
const BARE_BODY = createBody({})

export const game = {
  link: null,
  tick: 0,
  me: null,
  others: new Map(),
  names: new Map(),
  bodies: new Map(),
  food: new Map(),
  meal: null,
  bloom: null,
  pond: null,
  isLayingEgg: false,
  soupTraits: null,
  surfacedAt: 0,
}

export const bodyFor = id => game.bodies.get(id) || BARE_BODY
export const isMe = id => id === game.me?.id
export const nameOf = id => game.names.get(id) || 'Something'

export function forgetWorld() {
  game.link = null
  game.me = null
  game.meal = null
  game.pond = null
  game.isLayingEgg = false
  game.others.clear()
  game.names.clear()
  game.bodies.clear()
  game.food.clear()
}

const LIFE_NUMERALS = ['', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII', ' IX', ' X']
export const lifeMark = life => LIFE_NUMERALS[life] ?? ` ${life + 1}`

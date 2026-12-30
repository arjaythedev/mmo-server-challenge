import assert from 'node:assert'
import test from 'node:test'
import { NO_PARTS, replaceSide } from '../web/game/body.js'
import { EGG, SHIELD } from '../web/game/creature.js'
import { DIET } from '../web/game/diets.js'
import { PART } from '../web/game/parts.js'
import { createMind, rememberAttacker, think } from './brain.js'

const MY_ID = 1
const OTHER_ID = 2
const FRUIT_ID = 5
const MEAT_ID = 0x8005
const WITH_JAW = replaceSide(NO_PARTS, 0, { kind: PART.jaw, strength: 1, rarity: 0 })

const alwaysHalf = () => 0.5
const goesRight = course => Math.cos(course) > 0.9
const goesLeft = course => Math.cos(course) < -0.9
const thinkAt = (bot, now, hunters) => think(bot, now, alwaysHalf, hunters)

function thinkWithoutBeingStuckAt(bot, now) {
  bot.mind.lastPlaceSince = now
  return thinkAt(bot, now)
}

function createBot(diet, level = 5) {
  const mind = createMind(alwaysHalf)
  mind.lastPlace = { x: 500, y: 500 }
  mind.lastPlaceSince = 1000
  return {
    me: { id: MY_ID, x: 500, y: 500, level, state: 0, health: 80, fullHealth: 80 },
    others: new Map(),
    bodies: new Map([[MY_ID, { sides: diet === DIET.hunter ? WITH_JAW : NO_PARTS, diet }]]),
    food: new Map(),
    bloom: null,
    mind,
  }
}

function placeOther(bot, { x, level, state = 0, diet = DIET.none, sides = NO_PARTS }) {
  bot.others.set(OTHER_ID, { x, y: 500, speedX: 0, speedY: 0, level, state })
  bot.bodies.set(OTHER_ID, { sides, diet })
}

test('hunters chase, grazers mind their own business', () => {
  const hunter = createBot(DIET.hunter)
  placeOther(hunter, { x: 580, level: 4 })
  assert.ok(goesRight(thinkAt(hunter, 1000)))
  assert.equal(hunter.mind.mood, 'hunt')

  const grazer = createBot(DIET.grazer)
  placeOther(grazer, { x: 580, level: 4 })
  thinkAt(grazer, 1000)
  assert.notEqual(grazer.mind.mood, 'hunt')
})

test('a grazer that gets hit fights back when it can win', () => {
  const grazer = createBot(DIET.grazer)
  placeOther(grazer, { x: 580, level: 4 })
  rememberAttacker(grazer.mind, OTHER_ID, 1000)
  assert.ok(goesRight(thinkAt(grazer, 1100)))
})

test('the weak flee from a big hunter, tire, and flee again later', () => {
  const grazer = createBot(DIET.grazer, 2)
  placeOther(grazer, { x: 560, level: 8, diet: DIET.hunter, sides: WITH_JAW })
  assert.ok(goesLeft(thinkAt(grazer, 1000)))
  assert.equal(grazer.mind.mood, 'flee')
  thinkWithoutBeingStuckAt(grazer, 5200)
  assert.notEqual(grazer.mind.mood, 'flee')
  thinkWithoutBeingStuckAt(grazer, 10500)
  assert.equal(grazer.mind.mood, 'flee')
})

test('nobody attacks eggs, shielded creatures or tiny newcomers', () => {
  const spared = [
    { level: 4, state: EGG },
    { level: 4, state: SHIELD },
    { level: 0, state: 0 },
  ]
  for (const { level, state } of spared) {
    const hunter = createBot(DIET.hunter)
    placeOther(hunter, { x: 580, level, state })
    thinkAt(hunter, 1000)
    assert.notEqual(hunter.mind.mood, 'hunt')
  }
})

test('a chase ends and the prey is left alone for a while', () => {
  const hunter = createBot(DIET.hunter)
  placeOther(hunter, { x: 580, level: 4 })
  thinkAt(hunter, 1000)
  thinkWithoutBeingStuckAt(hunter, 8100)
  assert.notEqual(hunter.mind.mood, 'hunt')
  thinkWithoutBeingStuckAt(hunter, 19000)
  assert.equal(hunter.mind.mood, 'hunt')
})

test('a small creature is hunted by one bot at a time', () => {
  const hunter = createBot(DIET.hunter, 2)
  placeOther(hunter, { x: 580, level: 1 })
  thinkAt(hunter, 1000, new Map([[OTHER_ID, 1]]))
  assert.notEqual(hunter.mind.mood, 'hunt')
})

test('bots eat only what their diet allows', () => {
  const courseBetweenFruitAndMeat = diet => {
    const bot = createBot(diet)
    bot.food.set(FRUIT_ID, { x: 600, y: 500 })
    bot.food.set(MEAT_ID, { x: 400, y: 500 })
    return thinkAt(bot, 1000)
  }
  assert.ok(goesRight(courseBetweenFruitAndMeat(DIET.grazer)))
  assert.ok(!goesRight(courseBetweenFruitAndMeat(DIET.hunter)))
})

test('a bot stuck at a wall turns away', () => {
  const bot = createBot(DIET.grazer)
  bot.food.set(FRUIT_ID, { x: 600, y: 500 })
  assert.ok(goesRight(thinkAt(bot, 1000)))
  assert.ok(!goesRight(thinkAt(bot, 1700)))
})

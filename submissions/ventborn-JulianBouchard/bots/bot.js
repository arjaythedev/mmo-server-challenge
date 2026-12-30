import { readFlags } from '../web/game/creature.js'
import { replaceGarden } from '../web/game/food.js'
import { TOP_LEVEL } from '../web/game/state.js'
import { connect } from '../web/net/connection.js'
import { createMind, rememberAttacker, think } from './brain.js'

const TICK_MS = 50
const TICKS_PER_THOUGHT = 4
const BOUNCE_MS = 300
const SOUP_MS = 25000
const SHORTEST_WAIT_TO_LAY_MS = 60000
const LONGEST_EXTRA_WAIT_MS = 180000
const GROWTHS = 4
const MOST_OF_ONE_TRAIT = 3
const NO_KEPT_SIDE = 4
const SMALLEST_TURN = 0.04

const FIRST_SYLLABLES = ['Mo', 'Zu', 'Pip', 'Kra', 'Fen', 'Ola', 'Tib', 'Gru', 'Sel', 'Vex', 'Bram', 'Nix']
const LAST_SYLLABLES = ['ka', 'rro', 'lly', 'dd', 'nut', 'zzo', 'wick', 'bo', 'mir', 'sha', 'gg', 'pin']

const ignore = () => {}
const randomIndex = length => Math.floor(Math.random() * length)
const pickRandom = list => list[randomIndex(list.length)]
const randomName = () => pickRandom(FIRST_SYLLABLES) + pickRandom(LAST_SYLLABLES)

function growRandomTraits() {
  const traits = [0, 0, 0, 0]
  let growthsLeft = GROWTHS
  while (growthsLeft > 0) {
    const trait = randomIndex(traits.length)
    if (traits[trait] >= MOST_OF_ONE_TRAIT) continue
    traits[trait]++
    growthsLeft--
  }
  return traits
}

function strongestSide(sides) {
  let strongest = NO_KEPT_SIDE
  sides.forEach(({ kind, strength }, side) => {
    if (kind && (strongest === NO_KEPT_SIDE || strength > sides[strongest].strength)) strongest = side
  })
  return strongest
}

function layEggWhenReady(bot, now, tally) {
  if (bot.soupEnds && now > bot.soupEnds) {
    bot.soupEnds = 0
    bot.link.bringFromSoup(growRandomTraits())
  }
  if (bot.me.level < TOP_LEVEL || bot.soupEnds) return
  if (!bot.laysAt) bot.laysAt = now + SHORTEST_WAIT_TO_LAY_MS + Math.random() * LONGEST_EXTRA_WAIT_MS
  if (now < bot.laysAt) return
  bot.link.layEgg(strongestSide(bot.bodies.get(bot.me.id)?.sides ?? []))
  bot.laysAt = 0
  bot.soupEnds = now + SOUP_MS
  tally.eggs++
}

function switchPrey(hunters, previousId, nextId) {
  if (previousId === nextId) return
  if (previousId) {
    const huntersLeft = hunters.get(previousId) - 1
    if (huntersLeft) hunters.set(previousId, huntersLeft)
    else hunters.delete(previousId)
  }
  if (nextId) hunters.set(nextId, (hunters.get(nextId) ?? 0) + 1)
}

function isAlmostSameCourse(course, previous) {
  return previous !== null && Math.abs(Math.sin((course - previous) / 2)) < SMALLEST_TURN
}

function act(bot, now, { hunters, tally }) {
  layEggWhenReady(bot, now, tally)
  if (now < bot.bounceEnds) return
  const previousPrey = bot.mind.preyId
  const course = think(bot, now, Math.random, hunters)
  switchPrey(hunters, previousPrey, bot.mind.preyId)
  if (course === null || isAlmostSameCourse(course, bot.course)) return
  bot.course = course
  bot.link.move(Math.cos(course), Math.sin(course))
}

function createHandlers(bot, crowd, onGone) {
  const { tally } = crowd
  return {
    info: ignore,
    progress: ignore,
    shot: ignore,

    welcome({ id, x, y }) {
      bot.me = { id, x, y, level: 0, state: 0, health: 50, fullHealth: 50 }
      bot.link.bringFromSoup(growRandomTraits())
    },

    player(tick, id, x, y, flags) {
      const before = bot.others.get(id)
      const elapsed = before ? Math.max(1, tick - before.tick) * TICK_MS : 1
      const speedX = before ? (x - before.x) / elapsed : 0
      const speedY = before ? (y - before.y) / elapsed : 0
      const creature = { x, y, speedX, speedY, tick }
      readFlags(creature, flags)
      bot.others.set(id, creature)
    },

    leave(id) {
      bot.others.delete(id)
      bot.bodies.delete(id)
    },

    body(id, body) {
      bot.bodies.set(id, body)
    },

    garden(garden) {
      replaceGarden(bot.food, garden, bot.me)
    },

    picked(id) {
      bot.food.delete(id)
    },

    sprout(id, x, y) {
      bot.food.set(id, { x, y })
    },

    hotspot(bloom) {
      bot.bloom = bloom
    },

    health({ now, full }) {
      bot.me.health = now
      bot.me.fullHealth = full
    },

    hit({ by, on }) {
      if (on !== bot.me.id || by === on) return
      rememberAttacker(bot.mind, by, Date.now())
      tally.hits++
    },

    fell(id) {
      if (id === bot.me.id) tally.deaths++
    },

    bounce(dx, dy) {
      bot.bounceEnds = Date.now() + BOUNCE_MS
      bot.course = null
      bot.link.move(dx, dy)
    },

    tickEnd({ tick, x, y, flags }) {
      bot.me.x = x
      bot.me.y = y
      readFlags(bot.me, flags)
      if (tick % TICKS_PER_THOUGHT === bot.thinkingTurn) act(bot, Date.now(), crowd)
    },

    closed: () => onGone(bot),
  }
}

export function hatchBot(url, crowd, onGone) {
  const bot = {
    link: null,
    me: null,
    others: new Map(),
    bodies: new Map(),
    food: new Map(),
    bloom: null,
    mind: createMind(Math.random),
    thinkingTurn: randomIndex(TICKS_PER_THOUGHT),
    course: null,
    bounceEnds: 0,
    laysAt: 0,
    soupEnds: 0,
  }
  bot.link = connect(url, randomName(), createHandlers(bot, crowd, onGone))
  return bot
}

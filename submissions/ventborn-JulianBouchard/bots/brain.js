import { EGG, SHIELD, has } from '../web/game/creature.js'
import { DIET } from '../web/game/diets.js'
import { isMeat } from '../web/game/food.js'
import { PART } from '../web/game/parts.js'

const FULL_TURN = 6.283
const NOTICE_DISTANCE = 130
const ALARM_DISTANCE = 95
const CORNERED_DISTANCE = 45
const STEP_PER_MS = 0.1

const CHASE_MS = 7000
const GIVE_UP_MS = 10000
const FLEE_MS = 4000
const TIRED_MS = 5000
const GRUDGE_MS = 5000
const FOOD_PATIENCE_MS = 3500
const SKIP_FOOD_MS = 20000
const STUCK_MS = 600
const DETOUR_MS = 900
const FURTHEST_LEAD_MS = 600

const WEAK_HEALTH = 0.35
const HOPELESS_ODDS = 0.7
const MOST_REMEMBERED = 60

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const angleTo = (from, to) => Math.atan2(to.y - from.y, to.x - from.x)
const isProtected = creature => has(creature, EGG | SHIELD)

export function createMind(random) {
  return {
    mood: 'wander',
    boldness: 0.75 + random() * 0.5,
    followsBloom: random() < 0.25,
    preyId: 0,
    chaseEnds: 0,
    boredUntil: new Map(),
    fleeEnds: 0,
    tiredUntil: 0,
    foeId: 0,
    angryUntil: 0,
    foodId: 0,
    foodSince: 0,
    skipFoodUntil: new Map(),
    course: random() * FULL_TURN,
    lastPlace: { x: 0, y: 0 },
    lastPlaceSince: 0,
    detourEnds: 0,
    detourCourse: 0,
  }
}

export function rememberAttacker(mind, id, now) {
  mind.foeId = id
  mind.angryUntil = now + GRUDGE_MS
}

const isBoredOf = (mind, id, now) => mind.boredUntil.get(id) > now
const dietOf = ({ me, bodies }) => bodies.get(me.id)?.diet ?? DIET.none

function weaponStrength({ sides }) {
  const weapons = sides.filter(({ kind }) => kind && kind !== PART.fin && kind !== PART.shell)
  return weapons.reduce((total, { strength }) => total + 0.3 * strength, 0)
}

function fightingStrength(level, body) {
  const weapons = body ? weaponStrength(body) : 0
  const dietFactor = body?.diet === DIET.hunter ? 1.25 : 1
  return (level + 2) * (1 + weapons) * dietFactor
}

function neededOdds(diet, isAngry) {
  if (isAngry) return 0.6
  if (diet === DIET.hunter) return 0.8
  if (diet === DIET.grazer) return Infinity
  return 1.15
}

function hasRoomForHunter(mind, id, level, hunters) {
  const mostHunters = level < 3 ? 1 : 2
  return id === mind.preyId || (hunters.get(id) ?? 0) < mostHunters
}

function lookForFight(bot, now, hunters) {
  const { me, mind, others, bodies } = bot
  const diet = dietOf(bot)
  const vigour = me.health / Math.max(1, me.fullHealth)
  const myStrength = fightingStrength(me.level, bodies.get(me.id)) * (0.4 + 0.6 * vigour)
  let prey = null
  let preyDistance = NOTICE_DISTANCE
  let threat = null
  let threatDistance = ALARM_DISTANCE
  for (const [id, creature] of others) {
    const away = distance(creature, me)
    if (away > NOTICE_DISTANCE || isProtected(creature)) continue
    const body = bodies.get(id)
    const odds = myStrength / fightingStrength(creature.level, body)
    const isAngry = id === mind.foeId && now < mind.angryUntil
    const isDangerous = isAngry || body?.diet === DIET.hunter
    const wouldLose = odds < HOPELESS_ODDS || vigour < WEAK_HEALTH
    if (isDangerous && wouldLose && away < threatDistance) {
      threat = creature
      threatDistance = away
    }
    const wouldWin = odds * mind.boldness > neededOdds(diet, isAngry) && vigour > WEAK_HEALTH
    const isWorthIt = isAngry || creature.level >= me.level - 3
    const isFree = hasRoomForHunter(mind, id, creature.level, hunters) && !isBoredOf(mind, id, now)
    if (wouldWin && isWorthIt && isFree && away < preyDistance) {
      prey = { id, creature }
      preyDistance = away
    }
  }
  return { prey, threat }
}

function cheapestFood(bot, now) {
  const { me, mind, food } = bot
  const diet = dietOf(bot)
  let best = null
  let lowestCost = Infinity
  for (const [id, { x, y }] of food) {
    const wrongDiet = isMeat(id) ? DIET.grazer : DIET.hunter
    if (diet === wrongDiet || mind.skipFoodUntil.get(id) > now) continue
    const cost = distance({ x, y }, me) * (isMeat(id) ? 0.5 : 1)
    if (cost < lowestCost) {
      lowestCost = cost
      best = { id, x, y }
    }
  }
  return best
}

function chooseFood(bot, now) {
  const { mind } = bot
  const food = cheapestFood(bot, now)
  if (!food) return null
  if (mind.foodId !== food.id) {
    mind.foodId = food.id
    mind.foodSince = now
  }
  if (now - mind.foodSince > FOOD_PATIENCE_MS) mind.skipFoodUntil.set(food.id, now + SKIP_FOOD_MS)
  return food
}

function keepChasing(mind, prey, now) {
  if (!prey) {
    mind.preyId = 0
    return null
  }
  const isSamePrey = mind.preyId === prey.id
  if (isSamePrey && now > mind.chaseEnds) {
    mind.boredUntil.set(prey.id, now + GIVE_UP_MS)
    mind.preyId = 0
    return null
  }
  if (!isSamePrey) mind.chaseEnds = now + CHASE_MS
  mind.preyId = prey.id
  return prey
}

function shouldFlee(mind, now) {
  if (now < mind.tiredUntil) return false
  if (mind.mood !== 'flee') mind.fleeEnds = now + FLEE_MS
  if (now < mind.fleeEnds) return true
  mind.tiredUntil = now + TIRED_MS
  return false
}

function interceptCourse(me, prey) {
  const leadMs = Math.min(FURTHEST_LEAD_MS, distance(prey, me) / STEP_PER_MS)
  return angleTo(me, { x: prey.x + prey.speedX * leadMs, y: prey.y + prey.speedY * leadMs })
}

function hunterTrail({ me, mind, others, bloom }, now) {
  const [nearest] = [...others]
    .filter(([id, creature]) => !isProtected(creature) && !isBoredOf(mind, id, now))
    .map(([, creature]) => creature)
    .sort((a, b) => distance(a, me) - distance(b, me))
  return nearest ?? bloom
}

function wanderCourse(bot, now, random) {
  const { me, mind } = bot
  const trail = dietOf(bot) === DIET.hunter ? hunterTrail(bot, now) : null
  if (trail) return angleTo(me, trail) + (random() - 0.5) * 0.6
  mind.course += (random() - 0.5) * 0.5
  return mind.course
}

function chooseCourse(bot, now, random, hunters) {
  const { me, mind, bloom } = bot
  const { prey: seenPrey, threat } = lookForFight(bot, now, hunters)
  if (threat && shouldFlee(mind, now)) {
    mind.preyId = 0
    mind.mood = 'flee'
    return angleTo(threat, me)
  }
  if (threat && distance(threat, me) < CORNERED_DISTANCE) {
    mind.preyId = 0
    mind.mood = 'cornered'
    return angleTo(me, threat)
  }
  const prey = keepChasing(mind, seenPrey, now)
  if (prey) {
    mind.mood = 'hunt'
    return interceptCourse(me, prey.creature)
  }
  if (mind.followsBloom && bloom && distance(bloom, me) > bloom.radius * 0.8) {
    mind.mood = 'roam'
    return angleTo(me, bloom)
  }
  const food = chooseFood(bot, now)
  if (food) {
    mind.mood = 'eat'
    return angleTo(me, food)
  }
  mind.mood = 'wander'
  return wanderCourse(bot, now, random)
}

function avoidWalls({ me, mind }, course, now, random) {
  if (distance(me, mind.lastPlace) > 8) {
    mind.lastPlace = { x: me.x, y: me.y }
    mind.lastPlaceSince = now
  }
  if (now - mind.lastPlaceSince > STUCK_MS && now >= mind.detourEnds) {
    const side = random() < 0.5 ? 1 : -1
    mind.detourCourse = course + side * (1.2 + random())
    mind.detourEnds = now + DETOUR_MS
    mind.lastPlaceSince = now
  }
  return now < mind.detourEnds ? mind.detourCourse : course
}

function forgetOldThoughts({ skipFoodUntil, boredUntil }) {
  if (skipFoodUntil.size > MOST_REMEMBERED) skipFoodUntil.clear()
  if (boredUntil.size > MOST_REMEMBERED) boredUntil.clear()
}

export function think(bot, now, random = Math.random, hunters = new Map()) {
  if (has(bot.me, EGG)) return null
  forgetOldThoughts(bot.mind)
  return avoidWalls(bot, chooseCourse(bot, now, random, hunters), now, random)
}

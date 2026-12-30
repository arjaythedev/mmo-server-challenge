import { NO_PARTS } from '../game/body.js'
import { PART } from '../game/parts.js'
import { TRAIT } from '../game/traits.js'
import { sum } from '../math.js'

export const POND_WIDTH = 1280
export const POND_HEIGHT = 800
export const LURKERS = 8
export const LURKER_HEALTH = 24
export const BITES_TO_GROW = 5
export const GROWTHS = 4
export const MOST_OF_ONE_TRAIT = 3
export const NOTICE_DISTANCE = 75

const POND_EDGE = 16
const SPAWN_MARGIN = 25
const PLANTS = 50
const LURKER_SPAWN_DISTANCE = 190
const LURKER_SPAWN_TURN = 6.28
const LURKER_EDGE = 20
const LURKER_TURN = 0.16
const LURKER_WANDER = 0.5
const LURKER_STING = 11

const SWIM_SPEED = 5
const CHASE_SPEED = 4.1
const DRIFT_SPEED = 1.3
const TOUCH_DISTANCE = 25
const MOUTH_DISTANCE = 16
const FACING_COSINE = 0.54

const CHEW_TICKS = 20
const BOUNCE_TICKS = 6
const EGG_TICKS = 50
const SHIELD_TICKS = 60
const MEAT_TICKS = 700

const START_HEALTH = 50
const HEALTH_PER_SKIN = 8
const HEALTH_PER_BITE = 4
const MEAT_WORTH = 2
const PLANT_WORTH = 1
const MEAT_PER_LURKER = 4
const MEAT_SCATTER = 30

const KEPT_WEAPONS = [PART.jaw, PART.stinger, PART.spines, PART.spitter]
const KEPT_WEAPON_BITE = 8

export const angleTo = (from, to) => Math.atan2(to.y - from.y, to.x - from.x)
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
export const nearestTo = (point, things) =>
  things.reduce((best, thing) => (distance(thing, point) < distance(best, point) ? thing : best))

const isFacing = (creature, target) => Math.cos(angleTo(creature, target) - creature.face) > FACING_COSINE

function turnTowards(from, to, most) {
  const gap = Math.atan2(Math.sin(to - from), Math.cos(to - from))
  return from + Math.max(-most, Math.min(most, gap))
}

export const fullHealth = me => START_HEALTH + HEALTH_PER_SKIN * me.traits[TRAIT.skin]
export const sightRadius = me => 46 + 24 * me.traits[TRAIT.eyes]
export const isFullyGrown = pond => sum(pond.me.traits) === GROWTHS
export const needsGrowth = pond => pond.me.eaten >= BITES_TO_GROW

export function createPond(random = Math.random, keptSides = NO_PARTS) {
  const me = {
    x: POND_WIDTH / 2,
    y: POND_HEIGHT / 2,
    face: 0,
    moving: false,
    health: START_HEALTH,
    traits: [0, 0, 0, 0],
    eaten: 0,
    chewTicks: 0,
    eggTicks: 0,
    shieldTicks: SHIELD_TICKS,
    bounceTicks: 0,
    keptSides,
  }
  const pond = { me, random, plants: [], meat: [], lurkers: [], events: [], tick: 0, lurkersSpawned: 0 }
  refill(pond)
  return pond
}

function randomPlace({ random }) {
  return {
    x: SPAWN_MARGIN + random() * (POND_WIDTH - 2 * SPAWN_MARGIN),
    y: SPAWN_MARGIN + random() * (POND_HEIGHT - 2 * SPAWN_MARGIN),
  }
}

function spawnLurker(pond, place) {
  pond.lurkers.push({
    ...place,
    id: `lurker${pond.lurkersSpawned}`,
    face: pond.random() * LURKER_SPAWN_TURN,
    health: LURKER_HEALTH,
    bounceTicks: 0,
  })
  pond.lurkersSpawned++
}

function refill(pond) {
  while (pond.plants.length < PLANTS) pond.plants.push(randomPlace(pond))
  while (pond.lurkers.length < LURKERS) {
    const place = randomPlace(pond)
    if (distance(place, pond.me) > LURKER_SPAWN_DISTANCE) spawnLurker(pond, place)
  }
}

export function growTrait(pond, trait) {
  const { me } = pond
  if (!needsGrowth(pond) || me.traits[trait] >= MOST_OF_ONE_TRAIT) return false
  me.traits[trait]++
  me.eaten = 0
  if (trait === TRAIT.skin) me.health += HEALTH_PER_SKIN
  return true
}

function shift(creature, angle, speed) {
  const x = creature.x + Math.cos(angle) * speed
  const y = creature.y + Math.sin(angle) * speed
  creature.x = Math.max(POND_EDGE, Math.min(POND_WIDTH - POND_EDGE, x))
  creature.y = Math.max(POND_EDGE, Math.min(POND_HEIGHT - POND_EDGE, y))
}

function bounceBack(creature) {
  creature.bounceTicks--
  shift(creature, creature.bounceAngle, SWIM_SPEED)
}

function swimTurnRate(me) {
  const keptFins = me.keptSides.filter(side => side.kind === PART.fin).length
  return ((10 + 7 * me.traits[TRAIT.tail] + 7 * keptFins) * Math.PI) / 180
}

function swim(me, dx, dy) {
  const wantsToMove = Math.hypot(dx, dy) > 0.01
  me.moving = !me.eggTicks && (me.bounceTicks > 0 || wantsToMove)
  if (me.bounceTicks) {
    bounceBack(me)
  } else if (me.moving) {
    me.face = turnTowards(me.face, Math.atan2(dy, dx), swimTurnRate(me))
    shift(me, me.face, SWIM_SPEED)
  }
}

function isAtEdge({ x, y }) {
  return x < LURKER_EDGE || y < LURKER_EDGE || x > POND_WIDTH - LURKER_EDGE || y > POND_HEIGHT - LURKER_EDGE
}

function prowl(pond, lurker, isHunting) {
  if (lurker.bounceTicks) {
    bounceBack(lurker)
    return
  }
  const course = isHunting ? angleTo(lurker, pond.me) : lurker.face + (pond.random() - 0.5) * LURKER_WANDER
  lurker.face = turnTowards(lurker.face, course, LURKER_TURN)
  shift(lurker, lurker.face, isHunting ? CHASE_SPEED : DRIFT_SPEED)
  if (isAtEdge(lurker)) lurker.face = angleTo(lurker, { x: POND_WIDTH / 2, y: POND_HEIGHT / 2 })
}

function sideTowards(me, target) {
  const quarterTurns = Math.round((angleTo(me, target) - me.face) / (Math.PI / 2))
  return ((quarterTurns % 4) + 4) % 4
}

function biteDamage(me, lurker, keptPart) {
  const teethDamage = isFacing(me, lurker) ? 8 + 6 * me.traits[TRAIT.teeth] : 0
  const weaponDamage = KEPT_WEAPONS.includes(keptPart.kind) ? KEPT_WEAPON_BITE * keptPart.strength : 0
  return Math.round(teethDamage + weaponDamage)
}

function stingDamage(me, keptPart) {
  const skinFactor = 1 - 0.2 * me.traits[TRAIT.skin]
  const shellFactor = keptPart.kind === PART.shell ? 0.25 / keptPart.strength : 1
  return Math.max(1, Math.round(LURKER_STING * skinFactor * shellFactor))
}

function clash(pond, lurker) {
  const { me } = pond
  const keptPart = me.keptSides[sideTowards(me, lurker)]
  const bite = biteDamage(me, lurker, keptPart)
  if (bite) {
    lurker.health -= bite
    pond.events.push({ type: 'bit', lurker, damage: bite })
  }
  if (isFacing(lurker, me)) {
    const sting = stingDamage(me, keptPart)
    me.health -= sting
    pond.events.push({ type: 'stung', damage: sting })
  }
  me.bounceAngle = angleTo(lurker, me)
  me.bounceTicks = BOUNCE_TICKS
  lurker.bounceAngle = me.bounceAngle + Math.PI
  lurker.bounceTicks = BOUNCE_TICKS
}

function eatNearby(pond, food, worth) {
  const { me } = pond
  const index = food.findIndex(item => distance(item, me) < MOUTH_DISTANCE)
  if (index < 0) return false
  const [eaten] = food.splice(index, 1)
  me.eaten = Math.min(BITES_TO_GROW, me.eaten + worth)
  me.chewTicks = CHEW_TICKS
  me.health = Math.min(fullHealth(me), me.health + HEALTH_PER_BITE)
  pond.events.push({ type: 'ate', place: eaten })
  return true
}

function graze(pond) {
  if (pond.me.chewTicks) {
    pond.me.chewTicks--
    return
  }
  if (needsGrowth(pond)) return
  if (!eatNearby(pond, pond.meat, MEAT_WORTH)) eatNearby(pond, pond.plants, PLANT_WORTH)
}

function ageProtection(me) {
  if (me.eggTicks) {
    me.eggTicks--
    if (me.eggTicks) return
    me.health = fullHealth(me)
    me.shieldTicks = SHIELD_TICKS
  } else if (me.shieldTicks) {
    me.shieldTicks--
  }
}

function moveLurkers(pond) {
  const { me, lurkers } = pond
  const isHidden = me.eggTicks > 0 || me.shieldTicks > 0
  const chaser = nearestTo(me, lurkers)
  for (const lurker of lurkers) {
    prowl(pond, lurker, lurker === chaser && !isHidden && distance(lurker, me) < NOTICE_DISTANCE)
    const canClash = !isHidden && !me.bounceTicks && !lurker.bounceTicks
    if (canClash && distance(lurker, me) < TOUCH_DISTANCE) clash(pond, lurker)
  }
}

function dropMeat(pond, { x, y }) {
  for (let i = 0; i < MEAT_PER_LURKER; i++) {
    pond.meat.push({
      x: x + (pond.random() - 0.5) * MEAT_SCATTER,
      y: y + (pond.random() - 0.5) * MEAT_SCATTER,
      until: pond.tick + MEAT_TICKS,
    })
  }
}

function clearDeadLurkers(pond) {
  for (const lurker of pond.lurkers) {
    if (lurker.health > 0) continue
    dropMeat(pond, lurker)
    pond.events.push({ type: 'killed' })
  }
  pond.lurkers = pond.lurkers.filter(lurker => lurker.health > 0)
}

function returnToEgg(pond) {
  Object.assign(pond.me, { health: 0, eaten: 0, eggTicks: EGG_TICKS, bounceTicks: 0 })
  pond.events.push({ type: 'fell' })
}

export function stepPond(pond, dx, dy) {
  const { me } = pond
  pond.tick++
  pond.events = []
  ageProtection(me)
  if (me.eggTicks) swim(me, 0, 0)
  else swim(me, dx, dy)
  moveLurkers(pond)
  clearDeadLurkers(pond)
  pond.meat = pond.meat.filter(item => item.until > pond.tick)
  if (me.health <= 0 && !me.eggTicks) returnToEgg(pond)
  if (!me.eggTicks) graze(pond)
  refill(pond)
}

import assert from 'node:assert'
import test from 'node:test'
import { NO_PARTS, replaceSide } from '../game/body.js'
import { animationStep } from '../game/creature.js'
import { PART } from '../game/parts.js'
import { TRAIT } from '../game/traits.js'
import { sum } from '../math.js'
import {
  BITES_TO_GROW,
  LURKERS,
  LURKER_HEALTH,
  angleTo,
  createPond,
  distance,
  fullHealth,
  growTrait,
  isFullyGrown,
  nearestTo,
  needsGrowth,
  sightRadius,
  stepPond,
} from './pond.js'

const TICKS_PER_SECOND = 20
const LONGEST_RUN_TICKS = 600 * TICKS_PER_SECOND
const AHEAD = 0
const TURNED_AWAY = Math.PI

function seededRandom(seed) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let bits = Math.imul(state ^ (state >>> 15), 1 | state)
    bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function calmPond(traits = [0, 0, 0, 0]) {
  const pond = createPond(seededRandom(1))
  pond.me.shieldTicks = 0
  pond.me.traits = traits
  pond.plants = []
  for (const lurker of pond.lurkers) Object.assign(lurker, { x: 1200, y: 760 })
  return pond
}

function placeLurkerAhead(pond, face) {
  return Object.assign(pond.lurkers[0], { x: pond.me.x + 20, y: pond.me.y, face })
}

test('your front bites a Lurker, your back does not', () => {
  const lurkerHealthWhenFacing = face => {
    const pond = calmPond()
    const lurker = placeLurkerAhead(pond, 0)
    pond.me.face = face
    stepPond(pond, 0, 0)
    return lurker.health
  }
  assert.ok(lurkerHealthWhenFacing(AHEAD) < LURKER_HEALTH)
  assert.equal(lurkerHealthWhenFacing(TURNED_AWAY), LURKER_HEALTH)
})

test('teeth bite harder, skin hurts less, tail turns tighter, eyes see further', () => {
  const fightWith = traits => {
    const pond = calmPond(traits)
    const lurker = placeLurkerAhead(pond, Math.PI)
    stepPond(pond, 0, 0)
    return { lurkerHealth: lurker.health, myHealth: pond.me.health }
  }
  const plainFight = fightWith([0, 0, 0, 0])
  assert.ok(fightWith([0, 2, 0, 0]).lurkerHealth < plainFight.lurkerHealth)
  assert.ok(fightWith([0, 0, 2, 0]).myHealth > plainFight.myHealth)

  const turnWith = traits => {
    const pond = calmPond(traits)
    stepPond(pond, 0, 1)
    return pond.me.face
  }
  assert.ok(turnWith([2, 0, 0, 0]) > turnWith([0, 0, 0, 0]))

  assert.ok(sightRadius(calmPond([0, 0, 0, 1]).me) > sightRadius(calmPond().me))
})

test('a part kept from the last life works in the soup, on its own side only', () => {
  const fightWith = (keptSides, face) => {
    const pond = calmPond()
    const lurker = placeLurkerAhead(pond, Math.PI)
    pond.me.keptSides = keptSides
    pond.me.face = face
    stepPond(pond, 0, 0)
    return { lurkerHealth: lurker.health, myHealth: pond.me.health }
  }
  const jawInFront = replaceSide(NO_PARTS, 0, { kind: PART.jaw, strength: 2, rarity: 4 })
  const shellInFront = replaceSide(NO_PARTS, 0, { kind: PART.shell, strength: 2, rarity: 0 })
  assert.ok(fightWith(jawInFront, AHEAD).lurkerHealth < fightWith(NO_PARTS, AHEAD).lurkerHealth)
  assert.equal(fightWith(jawInFront, TURNED_AWAY).lurkerHealth, LURKER_HEALTH)
  assert.ok(fightWith(shellInFront, AHEAD).myHealth > fightWith(NO_PARTS, AHEAD).myHealth)
  assert.equal(fightWith(shellInFront, TURNED_AWAY).myHealth, fightWith(NO_PARTS, TURNED_AWAY).myHealth)
})

test('only the nearest Lurker chases', () => {
  const pond = calmPond()
  pond.lurkers.slice(0, 3).forEach((lurker, i) => {
    Object.assign(lurker, { x: pond.me.x + 40 + 12 * i, y: pond.me.y, face: Math.PI })
  })
  const before = pond.lurkers.map(lurker => lurker.x)
  stepPond(pond, 0, 0)
  assert.equal(pond.lurkers.filter((lurker, i) => before[i] - lurker.x > 3).length, 1)
})

test('meat comes only from dead Lurkers and never moves', () => {
  const pond = calmPond()
  const lurker = placeLurkerAhead(pond, 0)
  lurker.health = 1
  pond.me.chewTicks = 99
  assert.equal(pond.meat.length, 0)
  stepPond(pond, 0, 0)
  assert.equal(pond.meat.length, 4)
  assert.equal(pond.lurkers.length, LURKERS)
  const meatBefore = structuredClone(pond.meat)
  stepPond(pond, 0, 0)
  assert.deepEqual(pond.meat, meatBefore)
})

test('dying keeps what you grew and loses the food you were collecting', () => {
  const pond = calmPond([1, 0, 1, 0])
  const { me } = pond
  me.eaten = 3
  me.health = 1
  placeLurkerAhead(pond, Math.PI)
  stepPond(pond, 0, 0)
  assert.ok(me.eggTicks > 0)
  assert.equal(me.eaten, 0)
  assert.deepEqual(me.traits, [1, 0, 1, 0])
  for (let i = 0; i < 50; i++) stepPond(pond, 0, 0)
  assert.equal(me.eggTicks, 0)
  assert.ok(me.shieldTicks > 0)
  assert.equal(me.health, fullHealth(me))
})

test('growing waits for a full meal and stops at three of one', () => {
  const pond = calmPond()
  assert.equal(growTrait(pond, TRAIT.tail), false)
  for (const [pick, canGrow] of [true, true, true, false].entries()) {
    pond.me.eaten = BITES_TO_GROW
    assert.equal(growTrait(pond, TRAIT.tail), canGrow, `pick ${pick}`)
  }
})

function playSimply(seed) {
  const pond = createPond(seededRandom(seed))
  const { me } = pond
  let deaths = 0
  while (!isFullyGrown(pond) && pond.tick < LONGEST_RUN_TICKS) {
    if (needsGrowth(pond)) growTrait(pond, (seed + sum(me.traits)) % 4)
    const lurker = nearestTo(me, pond.lurkers)
    const food = nearestTo(me, [...pond.plants, ...pond.meat])
    const seesLurker = distance(lurker, me) < sightRadius(me)
    const course = angleTo(me, seesLurker ? lurker : food)
    stepPond(pond, Math.cos(course), Math.sin(course))
    if (pond.events.some(event => event.type === 'fell')) deaths++
  }
  return { seconds: pond.tick / TICKS_PER_SECOND, deaths }
}

test('a simple player leaves the soup in a fair time, with some danger', t => {
  const runs = Array.from({ length: 40 }, (_, seed) => playSimply(seed))
  const times = runs.map(run => run.seconds).sort((a, b) => a - b)
  const deathsPerRun = sum(runs.map(run => run.deaths)) / runs.length
  const [fastest, middle, slowest] = [times[0], times[20], times[39]]
  t.diagnostic(
    `soup seconds: fastest ${fastest}, middle ${middle}, slowest ${slowest}; deaths per run ${deathsPerRun}`,
  )
  assert.ok(middle > 25)
  assert.ok(slowest < 240)
})

test('every creature gets an animation step, also the one in the soup that has no number', () => {
  for (const id of ['soup', 7]) {
    for (const isMoving of [true, false]) assert.ok(Number.isInteger(animationStep(1234.5, id, isMoving)))
  }
  assert.notEqual(animationStep(0, 'soup', true), animationStep(75, 'soup', true))
})

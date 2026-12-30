import { createBody } from '../game/body.js'
import { TICK_MS } from '../game/creature.js'
import { addCrumbs, addHit, addWound, forgetFight, forgetHits } from '../game/effects.js'
import { SOUP_BODY, game } from '../game/state.js'
import { wantedDirection } from '../game/steering.js'
import { TRAITS } from '../game/traits.js'
import { play } from '../sound/mixer.js'
import { playMeal } from '../sound/moments.js'
import { hideCard, showCard } from '../ui/card.js'
import { forgetDueCard } from '../ui/due-card.js'
import { growthCard } from '../ui/growth-card.js'
import { tell } from '../ui/notice.js'
import { byId, setText, showPanels } from '../ui/page.js'
import { showSoupHealth } from '../ui/soup-status.js'
import { forgetPondTiles } from '../view/pond-tiles.js'
import { LURKER_HEALTH, createPond, growTrait, isFullyGrown, needsGrowth, stepPond } from './pond.js'

const LONGEST_PAUSE_MS = 500
const BITE_SPARK_ANGLE = 1
const STING_SPARK_ANGLE = 2

let clock = 0
let riseIntoLight = null

function dressForSoup() {
  const { keptSides, traits } = game.pond.me
  game.bodies.set(SOUP_BODY, createBody({ sides: keptSides, traits }))
}

function startGlide(creature, now) {
  creature.fromX = creature.x
  creature.fromY = creature.y
  creature.glideStart = now
  creature.glideMs = TICK_MS
}

function startGlides(now) {
  startGlide(game.pond.me, now)
  for (const lurker of game.pond.lurkers) startGlide(lurker, now)
}

export function hatchInSoup({ name, keptSides, onRise }) {
  forgetFight()
  forgetDueCard()
  hideCard()
  showPanels('status')
  byId('lay').hidden = true
  setText('who', name)
  game.pond = createPond(Math.random, keptSides)
  game.soupTraits = null
  riseIntoLight = onRise
  clock = performance.now()
  dressForSoup()
  startGlides(clock)
}

function leaveSoup() {
  const { traits } = game.pond.me
  game.pond = null
  game.bodies.delete(SOUP_BODY)
  game.surfacedAt = performance.now()
  forgetDueCard()
  forgetHits()
  forgetPondTiles()
  play('light')
  riseIntoLight(traits)
}

function grow(trait) {
  if (!game.pond || !growTrait(game.pond, trait)) return
  hideCard()
  clock = performance.now()
  dressForSoup()
  showSoupHealth()
  play('grow')
  tell(TRAITS[trait].grownText, 2500)
  if (isFullyGrown(game.pond)) leaveSoup()
}

const eventHandlers = {
  bit({ lurker, damage }) {
    addHit({ x: lurker.x, y: lurker.y, damage, byMe: true, sparkAngle: BITE_SPARK_ANGLE })
    addWound(lurker.id, Math.max(0, (lurker.health / LURKER_HEALTH) * 100))
    play('strike', { gap: 0 })
  },
  stung({ damage }) {
    const { x, y } = game.pond.me
    addHit({ x, y, damage, onMe: true, sparkAngle: STING_SPARK_ANGLE })
    play('hurt', { gap: 0 })
  },
  ate({ place }) {
    playMeal()
    addCrumbs(place, true)
  },
  killed() {
    play('kill')
    tell('Lurker down. Its meat counts double.')
  },
  fell() {
    play('fall')
    tell('A Lurker got you. You hatch again right here. What you grew is safe.', 5000)
  },
}

function stepSoup(pond) {
  clock += TICK_MS
  startGlides(clock)
  const [dx, dy] = wantedDirection()
  stepPond(pond, dx, dy)
  for (const event of pond.events) eventHandlers[event.type](event)
  for (const lurker of pond.lurkers) {
    if (lurker.glideStart === undefined) startGlide(lurker, clock)
  }
}

export function advanceSoup(now) {
  const { pond } = game
  if (needsGrowth(pond)) return
  if (now - clock > LONGEST_PAUSE_MS) clock = now - TICK_MS
  while (now - clock >= TICK_MS && !needsGrowth(pond)) stepSoup(pond)
  if (!needsGrowth(pond)) return
  showCard(growthCard(pond.me, grow))
  play('dna')
}

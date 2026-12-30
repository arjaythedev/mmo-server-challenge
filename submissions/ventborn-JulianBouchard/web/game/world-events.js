import { hatchInSoup } from '../soup/life.js'
import { play } from '../sound/mixer.js'
import { playMeal } from '../sound/moments.js'
import { hideCard } from '../ui/card.js'
import { forgetDueCard, refreshDueCard } from '../ui/due-card.js'
import { hideNotice, tell } from '../ui/notice.js'
import { byId, setText, showPanels } from '../ui/page.js'
import { resetZoom } from '../view/screen.js'
import { createBody } from './body.js'
import { EGG, createCreature, has, moveCreature, readFlags } from './creature.js'
import { addCrumbs, forgetFight, forgetWound } from './effects.js'
import { fightEvents } from './fight-events.js'
import { replaceGarden } from './food.js'
import { GLOWING_RARITY } from './parts.js'
import { bodyFor, forgetWorld, game, isMe, lifeMark } from './state.js'
import { steer } from './steering.js'

function returnToLand(traits) {
  game.link.bringFromSoup(traits)
  showPanels('status', 'mapbox')
  refreshDueCard()
  tell('Your egg hatches where you laid it. Your kept part is still with you.', 6000)
}

function startNextLife({ sides, life }) {
  play('layEgg')
  game.isLayingEgg = false
  hatchInSoup({ name: game.me.name + lifeMark(life), keptSides: sides, onRise: returnToLand })
  tell('A new life in the dark. The part you kept came with you, and it works down here too.', 7000)
}

function playNewMeal(meal, previous) {
  const isNewDna = meal.offer.length > 0 && !previous?.offer.length
  if (isNewDna) play(meal.offer.some(part => part.rarity >= GLOWING_RARITY) ? 'rareDna' : 'dna')
  if (meal.leap && !previous?.leap) play('leap')
}

function playMyChanges(previousLevel, wasEgg) {
  if (game.me.level > previousLevel) play('grow')
  if (wasEgg && !has(game.me, EGG)) play('hatch')
}

export const worldEvents = {
  ...fightEvents,

  welcome({ id, tick, x, y, name }) {
    game.me = { ...createCreature(x, y, tick), id, name }
    showPanels('status', 'mapbox')
    setText('who', name)
    game.link.chooseMyself()
    if (game.soupTraits) {
      game.link.bringFromSoup(game.soupTraits)
      game.soupTraits = null
      tell('You rise into the light. You are not alone up here. Eat fruit to grow.', 6000)
    }
    steer({ evenIfUnchanged: true })
  },

  player(tick, id, x, y, flags) {
    let creature = game.others.get(id)
    if (!creature) {
      creature = createCreature(x, y, tick)
      game.others.set(id, creature)
    }
    readFlags(creature, flags)
    moveCreature(creature, x, y, tick, bodyFor(id))
  },

  leave(id) {
    game.others.delete(id)
    game.names.delete(id)
    game.bodies.delete(id)
    forgetWound(id)
  },

  info(id, name) {
    game.names.set(id, name)
  },

  garden(garden) {
    replaceGarden(game.food, garden, game.me)
  },

  picked(id, eater) {
    const food = game.food.get(id)
    game.food.delete(id)
    if (game.pond) return
    if (isMe(eater)) playMeal()
    if (food && eater) addCrumbs(food, isMe(eater))
  },

  sprout(id, x, y) {
    game.food.set(id, { x, y })
  },

  body(id, parts) {
    const isReborn = isMe(id) && parts.life > bodyFor(id).life
    const isChanged = isMe(id) && !isReborn && game.bodies.has(id)
    if (isChanged && !game.pond) play('splice')
    game.bodies.set(id, createBody(parts))
    if (isReborn) startNextLife(parts)
    else refreshDueCard()
  },

  progress(meal) {
    if (!game.pond) playNewMeal(meal, game.meal)
    game.meal = meal
    refreshDueCard()
  },

  hotspot(bloom) {
    if (game.bloom && !game.pond) play('bloom')
    game.bloom = bloom
  },

  tickEnd({ tick, x, y, flags }) {
    game.tick = tick
    const { me } = game
    if (!me) return
    const wasEgg = has(me, EGG)
    const previousLevel = me.level
    readFlags(me, flags)
    if (!game.pond) playMyChanges(previousLevel, wasEgg)
    moveCreature(me, x, y, tick, bodyFor(me.id))
    if (wasEgg !== has(me, EGG)) steer({ evenIfUnchanged: true })
  },

  closed() {
    forgetWorld()
    forgetFight()
    forgetDueCard()
    hideNotice()
    hideCard()
    resetZoom()
    showPanels('join')
    byId('lay').hidden = true
    setText('why', 'Lost the connection to the world. Hatch again when the server is running.')
  },
}

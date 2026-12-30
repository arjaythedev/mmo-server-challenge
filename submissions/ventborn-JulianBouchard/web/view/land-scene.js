import { FRUIT_ART, MEAT_ART } from '../art/props.js'
import { bodyScale } from '../game/body.js'
import { positionAt } from '../game/creature.js'
import { DIET } from '../game/diets.js'
import { isMeat } from '../game/food.js'
import { bodyFor, game, lifeMark } from '../game/state.js'
import { showLandStatus } from '../ui/land-status.js'
import { drawMinimap } from '../ui/minimap.js'
import { drawBloom } from './bloom.js'
import { SIGHT, drawCreature } from './creatures.js'
import { drawCrumbs, drawFight } from './effects.js'
import { canvasX, canvasY, context, fillAroundCenter, fillScreen, isNearScreen, lookAt } from './screen.js'
import { drawCentered, outlinedText } from './shapes.js'
import { drawTerrain, terrainMap } from './terrain-tiles.js'

const DAWN_MS = 2600
const NAME_DISTANCE = 60
const MOST_NAMES = 5
const FOOD_MARGIN = 30
const FRUIT_SIZE = 42
const MEAT_SIZE = 48
const INEDIBLE_ALPHA = 0.35
const SIGHT_BLUR = 25

function drawFood(now) {
  const { diet } = bodyFor(game.me.id)
  for (const [id, { x, y }] of game.food) {
    const u = Math.round(canvasX(x))
    const v = Math.round(canvasY(y + Math.sin(now / 400 + id) * 0.8))
    if (!isNearScreen(u, v, FOOD_MARGIN)) continue
    const isInedible = diet === (isMeat(id) ? DIET.grazer : DIET.hunter)
    context.globalAlpha = isInedible ? INEDIBLE_ALPHA : 1
    if (isMeat(id)) drawCentered(MEAT_ART, u, v, MEAT_SIZE)
    else drawCentered(FRUIT_ART, u, v, FRUIT_SIZE)
  }
  context.globalAlpha = 1
}

function drawEveryone(now) {
  const { me, others } = game
  const fromBackToFront = [...others].sort(([, a], [, b]) => a.y - b.y)
  for (const [id, creature] of fromBackToFront) drawCreature(creature, id, now, false)
  drawCreature(me, me.id, now, true)
}

function nearestCreatures(x, y) {
  const distance = creature => Math.hypot(creature.x - x, creature.y - y)
  return [...game.others]
    .filter(([, creature]) => distance(creature) < NAME_DISTANCE)
    .sort(([, a], [, b]) => distance(a) - distance(b))
    .slice(0, MOST_NAMES)
}

function drawNames(x, y, now) {
  context.font = '700 15px "Atkinson Hyperlegible",sans-serif'
  context.textAlign = 'center'
  context.lineJoin = 'round'
  context.lineWidth = 4
  context.strokeStyle = '#2c1a26'
  context.fillStyle = '#fbf1da'
  for (const [id, creature] of nearestCreatures(x, y)) {
    const [creatureX, creatureY] = positionAt(creature, now)
    const name = `${game.names.get(id) || ''}${lifeMark(bodyFor(id).life)}`
    outlinedText(name, canvasX(creatureX), canvasY(creatureY) - 12 - 30 * bodyScale(creature.level))
  }
}

function drawEdgeOfSight() {
  fillAroundCenter(SIGHT - SIGHT_BLUR, SIGHT + SIGHT_BLUR, '#2c1a2600', '#2c1a2690')
}

function drawDawn(now) {
  const progress = (now - game.surfacedAt) / DAWN_MS
  if (progress >= 1) return
  context.globalAlpha = 1 - progress * progress
  fillScreen('#0d0814')
  context.globalAlpha = 1
}

export function drawStartScene(now) {
  const x = 1962 + Math.sin(now / 9000) * 150
  const y = 6087 + Math.cos(now / 9000) * 100
  lookAt(x, y)
  drawTerrain()
  drawBloom(x, y, now)
  drawDawn(now)
}

export function drawLandScene(now) {
  const [x, y] = positionAt(game.me, now)
  lookAt(x, y)
  drawTerrain()
  drawBloom(x, y, now)
  drawFood(now)
  drawEveryone(now)
  drawCrumbs(now)
  drawEdgeOfSight()
  drawNames(x, y, now)
  drawFight(now)
  drawDawn(now)
  showLandStatus(now)
  drawMinimap(terrainMap(), x, y, now)
}

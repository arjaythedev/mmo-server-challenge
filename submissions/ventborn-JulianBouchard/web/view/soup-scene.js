import { LURKER_ART, LURKER_FRAMES, MEAT_ART, PLANKTON_ART } from '../art/props.js'
import { EGG, SHIELD, positionAt } from '../game/creature.js'
import { SOUP_BODY, game } from '../game/state.js'
import { distance, sightRadius } from '../soup/pond.js'
import { showSoupStatus } from '../ui/soup-status.js'
import { drawCreature, drawCreatureMarks } from './creatures.js'
import { drawCrumbs, drawFight } from './effects.js'
import { drawPond } from './pond-tiles.js'
import {
  SCALE,
  camera,
  canvasX,
  canvasY,
  context,
  distanceFromCenter,
  fillAroundCenter,
  lookAt,
} from './screen.js'
import { drawCentered } from './shapes.js'

const SOUP_LEVEL = 1
const DRAW_DISTANCE = 200
const FOOD_SIZE = 48
const LURKER_SIZE = 192
const LURKER_FRAME_MS = 90
const MOUTH_ARC_RADIUS = 58
const EYES_FROM = 0.8
const EYES_BEYOND = 60

function drawFood(art, { x, y }) {
  const left = Math.round(canvasX(x) - FOOD_SIZE / 2)
  const top = Math.round(canvasY(y) - FOOD_SIZE / 2)
  context.drawImage(art, left, top, FOOD_SIZE, FOOD_SIZE)
}

function drawLurker(lurker, now) {
  const [x, y] = positionAt(lurker, now)
  const u = canvasX(x)
  const v = canvasY(y)
  const frame = Math.floor(now / LURKER_FRAME_MS) % LURKER_FRAMES
  context.save()
  context.translate(u, v)
  context.rotate(lurker.face)
  drawCentered(LURKER_ART[frame], 0, 0, LURKER_SIZE)
  context.restore()
  drawCreatureMarks({ level: SOUP_LEVEL, state: 0 }, lurker.id, u, v, now)
}

function drawMouthArc({ face }) {
  const { width, height } = context.canvas
  context.strokeStyle = '#8df0d8'
  context.globalAlpha = 0.55
  context.lineWidth = 4
  context.beginPath()
  context.arc(width / 2, height / 2, MOUTH_ARC_RADIUS, face - 1, face + 1)
  context.stroke()
  context.globalAlpha = 1
}

function drawEyes({ face }, x, y) {
  const ahead = Math.cos(face)
  const across = Math.sin(face)
  context.fillStyle = '#ff5a40'
  context.globalAlpha = 0.75
  for (const side of [-1, 1]) {
    const eyeX = x - camera.left + ahead * 8 - across * 5 * side
    const eyeY = y - camera.top + across * 8 + ahead * 5 * side
    context.fillRect(eyeX * SCALE - 3, eyeY * SCALE - 3, 6, 6)
  }
}

function drawDarkness(sight, lurkers, now) {
  fillAroundCenter(sight * 0.5, sight, '#0d081400', '#0d0814')
  for (const lurker of lurkers) {
    const [x, y] = positionAt(lurker, now)
    const fromCenter = distanceFromCenter(x, y)
    if (fromCenter >= sight * EYES_FROM && fromCenter <= sight + EYES_BEYOND) drawEyes(lurker, x, y)
  }
  context.globalAlpha = 1
}

function stateFlags({ eggTicks, shieldTicks }) {
  return (eggTicks ? EGG : 0) | (shieldTicks ? SHIELD : 0)
}

export function drawSoupScene(now) {
  const { me, plants, meat, lurkers } = game.pond
  const isClose = thing => distance(thing, me) < DRAW_DISTANCE
  me.level = SOUP_LEVEL
  me.state = stateFlags(me)
  showSoupStatus(now)
  lookAt(...positionAt(me, now))
  drawPond()
  for (const plant of plants) {
    if (isClose(plant)) drawFood(PLANKTON_ART, plant)
  }
  for (const item of meat) drawFood(MEAT_ART, item)
  for (const lurker of lurkers) {
    if (isClose(lurker)) drawLurker(lurker, now)
  }
  drawCreature(me, SOUP_BODY, now, true)
  if (!me.eggTicks) drawMouthArc(me)
  drawCrumbs(now)
  drawDarkness(sightRadius(me), lurkers, now)
  drawFight(now)
}

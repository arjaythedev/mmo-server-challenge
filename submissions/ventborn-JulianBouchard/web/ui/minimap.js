import { game } from '../game/state.js'
import { byId, setText } from './page.js'

const REDRAW_MS = 200
const UNITS_PER_PIXEL = 25
const TICKS_PER_SECOND = 20
const TICKS_PER_BLOOM = 1200
const HURRY_SECONDS = 10

const context = byId('map').getContext('2d')
let drawnAt = 0

function drawDot(x, y, radius, color) {
  context.beginPath()
  context.arc(x / UNITS_PER_PIXEL, y / UNITS_PER_PIXEL, radius, 0, 2 * Math.PI)
  context.fillStyle = color
  context.fill()
  context.lineWidth = 3
  context.strokeStyle = '#2c1a26'
  context.stroke()
}

function showBloomTime() {
  const ticksLeft = TICKS_PER_BLOOM - (game.tick % TICKS_PER_BLOOM)
  const seconds = Math.ceil(ticksLeft / TICKS_PER_SECOND)
  setText('bloomtext', `Bloom moves in ${seconds} s`)
  byId('bloombar').style.width = `${(ticksLeft / TICKS_PER_BLOOM) * 100}%`
  byId('bloomtime').classList.toggle('hurry', seconds <= HURRY_SECONDS)
}

export function drawMinimap(map, x, y, now) {
  if (!map || now - drawnAt <= REDRAW_MS) return
  drawnAt = now
  context.drawImage(map, 0, 0)
  if (game.bloom) drawDot(game.bloom.x, game.bloom.y, 11, '#ff9a3c')
  drawDot(x, y, 8, '#3ff0d0')
  showBloomTime()
}

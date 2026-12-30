import { TURN } from '../math.js'
import { EGG, has } from './creature.js'
import { game } from './state.js'

const DRAG_DEAD_ZONE = 12
const DRAG_DIRECTIONS = 32
const BOUNCE_MS = 300
const BOUNCE_SLACK_MS = 20

const pressedKeys = new Set()
let drag = null
let sentDirection = '0,0'
let bounceEnds = 0

const isPressed = (...codes) => (codes.some(code => pressedKeys.has(code)) ? 1 : 0)

export function wantedDirection() {
  if (drag && Math.hypot(drag.dx, drag.dy) > DRAG_DEAD_ZONE) {
    const turn = Math.atan2(drag.dy, drag.dx) / TURN
    const angle = (Math.round(turn * DRAG_DIRECTIONS) / DRAG_DIRECTIONS) * TURN
    return [Math.cos(angle), Math.sin(angle)]
  }
  return [
    isPressed('KeyD', 'ArrowRight') - isPressed('KeyA', 'ArrowLeft'),
    isPressed('KeyS', 'ArrowDown') - isPressed('KeyW', 'ArrowUp'),
  ]
}

export function steer({ evenIfUnchanged = false } = {}) {
  const { me, link } = game
  if (!me || !link || performance.now() < bounceEnds - BOUNCE_SLACK_MS) return
  const [dx, dy] = has(me, EGG) ? [0, 0] : wantedDirection()
  const direction = `${dx},${dy}`
  if (direction === sentDirection && !evenIfUnchanged) return
  sentDirection = direction
  link.move(dx, dy)
}

export function bounceAway(dx, dy) {
  bounceEnds = performance.now() + BOUNCE_MS
  game.link.move(dx, dy)
  setTimeout(() => steer({ evenIfUnchanged: true }), BOUNCE_MS)
}

export function pressKey(code) {
  pressedKeys.add(code)
  steer()
}

export function releaseKey(code) {
  pressedKeys.delete(code)
  steer()
}

export function releaseEverything() {
  pressedKeys.clear()
  endDrag()
}

export function startDrag(x, y) {
  drag = { startX: x, startY: y, dx: 0, dy: 0 }
}

export function moveDrag(x, y) {
  if (!drag) return
  drag.dx = x - drag.startX
  drag.dy = y - drag.startY
  steer()
}

export function endDrag() {
  drag = null
  steer()
}

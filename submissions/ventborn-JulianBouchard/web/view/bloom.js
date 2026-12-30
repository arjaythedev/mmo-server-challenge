import { game } from '../game/state.js'
import { SCALE, canvasX, canvasY, context } from './screen.js'
import { circlePath } from './shapes.js'

const VISIBLE_MARGIN = 200
const ARROW_REACH = 130
const ARROW_REACH_OF_WIDTH = 0.3
const ARROW_BACK_ANGLE = 2.4

function drawRing({ x, y, radius }, now) {
  circlePath(canvasX(x), canvasY(y), radius * SCALE)
  context.fillStyle = '#ff9a3c33'
  context.fill()
  context.lineWidth = 6 + Math.sin(now / 300) * 2
  context.strokeStyle = '#ffb060'
  context.stroke()
}

function drawArrow(angle) {
  const { width, height } = context.canvas
  const reach = Math.min(ARROW_REACH, width * ARROW_REACH_OF_WIDTH)
  const u = width / 2 + Math.cos(angle) * reach
  const v = height / 2 + Math.sin(angle) * reach
  const corner = (radius, turn) => [u + Math.cos(angle + turn) * radius, v + Math.sin(angle + turn) * radius]
  context.beginPath()
  context.moveTo(...corner(22, 0))
  context.lineTo(...corner(17, ARROW_BACK_ANGLE))
  context.lineTo(...corner(17, -ARROW_BACK_ANGLE))
  context.closePath()
  context.lineWidth = 4
  context.strokeStyle = '#2c1a26'
  context.stroke()
  context.fillStyle = '#ff9a3c'
  context.fill()
}

export function drawBloom(x, y, now) {
  const { bloom } = game
  if (!bloom) return
  const distance = Math.hypot(bloom.x - x, bloom.y - y)
  if (distance < bloom.radius + VISIBLE_MARGIN) drawRing(bloom, now)
  if (distance >= bloom.radius) drawArrow(Math.atan2(bloom.y - y, bloom.x - x))
}

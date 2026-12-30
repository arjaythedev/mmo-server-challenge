import { byId } from '../ui/page.js'

export const SCALE = 3

const ZOOM_SPEED = 0.04
const ZOOM_CLOSE_ENOUGH = 0.01

const canvas = byId('view')
export const context = canvas.getContext('2d')

export const camera = { left: 0, top: 0, width: 0, height: 0, zoomLevel: 0 }

export const canvasX = x => (x - camera.left) * SCALE
export const canvasY = y => (y - camera.top) * SCALE

export function fitScreen() {
  const longestSide = Math.max(innerWidth, innerHeight)
  const visibleLength = 330 + 13 * camera.zoomLevel
  camera.width = Math.round((visibleLength * innerWidth) / longestSide)
  camera.height = Math.round((visibleLength * innerHeight) / longestSide)
  canvas.width = camera.width * SCALE
  canvas.height = camera.height * SCALE
}

export function resetZoom() {
  camera.zoomLevel = 0
  fitScreen()
}

export function zoomTowards(level) {
  if (Math.abs(level - camera.zoomLevel) <= ZOOM_CLOSE_ENOUGH) return
  camera.zoomLevel += (level - camera.zoomLevel) * ZOOM_SPEED
  fitScreen()
}

export function lookAt(x, y) {
  camera.left = x - camera.width / 2
  camera.top = y - camera.height / 2
}

export const distanceFromCenter = (x, y) =>
  Math.hypot(x - camera.left - camera.width / 2, y - camera.top - camera.height / 2)

export function isNearScreen(u, v, margin) {
  return u >= -margin && v >= -margin && u <= canvas.width + margin && v <= canvas.height + margin
}

export function fillScreen(style) {
  context.fillStyle = style
  context.fillRect(0, 0, canvas.width, canvas.height)
}

export function fillAroundCenter(innerRadius, outerRadius, innerColor, outerColor) {
  const u = canvas.width / 2
  const v = canvas.height / 2
  const gradient = context.createRadialGradient(u, v, innerRadius * SCALE, u, v, outerRadius * SCALE)
  gradient.addColorStop(0, innerColor)
  gradient.addColorStop(1, outerColor)
  fillScreen(gradient)
}

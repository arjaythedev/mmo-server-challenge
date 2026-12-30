import { context } from './screen.js'

const FULL_CIRCLE = 2 * Math.PI

export function circlePath(u, v, radius) {
  context.beginPath()
  context.arc(u, v, radius, 0, FULL_CIRCLE)
}

export function fillEllipse(u, v, radiusX, radiusY, color) {
  context.fillStyle = color
  context.beginPath()
  context.ellipse(u, v, radiusX, radiusY, 0, 0, FULL_CIRCLE)
  context.fill()
}

export function strokeCircle(u, v, radius, lineWidth, color) {
  circlePath(u, v, radius)
  context.lineWidth = lineWidth
  context.strokeStyle = color
  context.stroke()
}

export function fillSquare(left, top, size, color) {
  context.fillStyle = color
  context.fillRect(left, top, size, size)
}

export function drawCentered(image, u, v, width, height = width) {
  context.drawImage(image, u - width / 2, v - height / 2, width, height)
}

export function outlinedText(text, u, v) {
  context.strokeText(text, u, v)
  context.fillText(text, u, v)
}

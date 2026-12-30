import { MATERIAL } from './materials.js'
import { shade } from './shading.js'

const PLAIN_GROUND = { material: MATERIAL.land, light: 0.5 }

export function createCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

export function canvasFromPixels(pixels, width, height) {
  const canvas = createCanvas(width, height)
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0)
  return canvas
}

export function cutOut(layer) {
  const pixels = shade(layer, () => PLAIN_GROUND)
  layer.owners.forEach((owner, index) => {
    if (!owner) pixels[index * 4 + 3] = 0
  })
  return canvasFromPixels(pixels, layer.width, layer.height)
}

export function inkedBounds(canvas) {
  const { width, height } = canvas
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data
  let left = width
  let top = height
  let right = 0
  let bottom = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = pixels[(y * width + x) * 4 + 3]
      if (!alpha) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 }
}

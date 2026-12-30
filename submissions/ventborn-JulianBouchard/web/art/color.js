import { clamp } from '../math.js'

export function parseHex(hex) {
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)]
}

export const parseRamp = text => text.split(' ').map(parseHex)

export function mix(from, to, amount) {
  return [
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount,
  ]
}

export function pickFromRamp(ramp, light) {
  const position = clamp(light) * (ramp.length - 1)
  const index = Math.min(ramp.length - 2, Math.floor(position))
  return mix(ramp[index], ramp[index + 1], position - index)
}

export function writePixel(pixels, index, color) {
  pixels[index * 4] = color[0]
  pixels[index * 4 + 1] = color[1]
  pixels[index * 4 + 2] = color[2]
  pixels[index * 4 + 3] = 255
}

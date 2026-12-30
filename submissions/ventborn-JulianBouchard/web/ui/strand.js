import { EMPTY, FLASH, GOLD, TEAL } from './gauge-colors.js'
import { byId } from './page.js'

const WIDTH = 64
const HEIGHT = 13
const MIDDLE = (HEIGHT - 1) / 2
const SHINE_MS_PER_PIXEL = 9
const NO_SHINE = -99
const FRONT_EMPTY = '#7a5f68'
const BACK_EMPTY = '#66505a'

const waveAt = (x, rungs) => Math.sin((((x / WIDTH) * rungs) / 5) * Math.PI) * 5

function rungColors(isLit, isPopping, isReady) {
  if (!isLit) return { upper: EMPTY, lower: EMPTY }
  if (isPopping) return { upper: FLASH, lower: FLASH }
  if (isReady) return { upper: GOLD.light, lower: GOLD.mid }
  return { upper: GOLD.mid, lower: TEAL.light }
}

function drawRungs(context, { full, of, isReady }, isPopping) {
  for (let i = 0; i < of; i++) {
    const x = Math.round(((i + 0.5) * WIDTH) / of) - 1
    const length = Math.max(1, Math.round(Math.abs(waveAt(x + 1, of))))
    const { upper, lower } = rungColors(i < full, isPopping && i === full - 1, isReady)
    context.fillStyle = upper
    context.fillRect(x, MIDDLE - length, 2, length)
    context.fillStyle = lower
    context.fillRect(x, MIDDLE, 2, length + 1)
  }
}

function backboneColor(isFront, isFull, isReady) {
  if (!isFull) return isFront ? FRONT_EMPTY : BACK_EMPTY
  const shades = isReady ? GOLD : TEAL
  return isFront ? shades.light : shades.mid
}

function drawBackbone(context, { full, of, isReady }, side, shineX) {
  const fullWidth = (full / of) * WIDTH
  for (let x = 0; x < WIDTH; x++) {
    const y = Math.round(MIDDLE + waveAt(x + 0.5, of) * side)
    const isShining = Math.abs(x - shineX) < 3
    context.fillStyle = isShining ? FLASH : backboneColor(side > 0, x < fullWidth, isReady)
    context.fillRect(x, y, 1, 2)
  }
}

export function drawStrand(strand, isPopping, now) {
  const context = byId('strand').getContext('2d')
  const shineX = strand.isReady ? (now / SHINE_MS_PER_PIXEL) % (WIDTH * 1.8) : NO_SHINE
  context.clearRect(0, 0, WIDTH, HEIGHT)
  drawRungs(context, strand, isPopping)
  drawBackbone(context, strand, 1, shineX)
  drawBackbone(context, strand, -1, shineX)
}

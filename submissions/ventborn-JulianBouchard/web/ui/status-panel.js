import { drawBadge, paintBadgeCreature } from './badge.js'
import { healthMood } from './gauges.js'
import { byId, setText } from './page.js'
import { drawStrand } from './strand.js'

const POP_MS = 420
const FLASH_MS = POP_MS * 2
const FLASH_BLINK_MS = 140
const SHINE_FRAME_MS = 60
const RING_SPEED = 0.15
const RING_CLOSE_ENOUGH = 0.004
const LONG_AGO = -1e4

export const LAND = 'land'
export const SOUP = 'soup'

const shown = {
  place: '',
  strandFull: 0,
  ringTarget: 0,
  ringPart: 0,
  size: 0,
  poppedAt: LONG_AGO,
  flashedAt: LONG_AGO,
  creature: null,
  spriteKey: '',
  drawing: '',
}

function switchPlace({ strand, ring, size }, place) {
  shown.place = place
  shown.ringPart = ring.part
  shown.strandFull = strand.full
  shown.size = size
}

function noticeProgress({ strand, ring, size }, now) {
  const hasGrown = size > shown.size
  const hasTakenStep = ring.steps > 0 && ring.part > shown.ringTarget
  if (strand.full > shown.strandFull) shown.poppedAt = now
  if (hasGrown || hasTakenStep) shown.flashedAt = now
  if (hasGrown) shown.ringPart = 0
  shown.strandFull = strand.full
  shown.size = size
  shown.ringTarget = ring.part
}

function easeRing(target) {
  shown.ringPart += (target - shown.ringPart) * RING_SPEED
  if (Math.abs(target - shown.ringPart) < RING_CLOSE_ENOUGH) shown.ringPart = target
}

function updateCreature(body) {
  if (shown.spriteKey === body.spriteKey) return
  shown.spriteKey = body.spriteKey
  shown.creature = paintBadgeCreature(body)
  shown.drawing = ''
}

function drawGauges({ strand, ring }, now, place) {
  const sinceFlash = now - shown.flashedAt
  const isPopping = now - shown.poppedAt < POP_MS
  const isFlashing = sinceFlash < FLASH_MS && Math.floor(sinceFlash / FLASH_BLINK_MS) % 2 === 0
  const drawing = [
    place,
    shown.ringPart.toFixed(3),
    strand.full,
    strand.of,
    isPopping,
    isFlashing,
    strand.isReady && Math.floor(now / SHINE_FRAME_MS),
  ].join()
  if (drawing === shown.drawing) return
  shown.drawing = drawing
  drawBadge(shown.creature, {
    steps: ring.steps,
    filledPart: shown.ringPart,
    isFlashing,
    isInSoup: place === SOUP,
  })
  drawStrand(strand, isPopping, now)
}

export function showGauges(gauges, body, now, place) {
  const { strand, ring, size } = gauges
  if (shown.place !== place) switchPlace(gauges, place)
  noticeProgress(gauges, now)
  easeRing(ring.part)
  updateCreature(body)
  drawGauges(gauges, now, place)
  setText('dna', strand.text)
  setText('growth', ring.text)
  setText('size', size ? `${size}` : '')
  byId('size').hidden = !size
  byId('dna').classList.toggle('ready', strand.isReady)
}

export function showKind(text, color = '#dcc094') {
  const kind = byId('kind')
  setText('kind', text)
  kind.style.color = color
  kind.hidden = !text
}

export function showHealth({ now, full }) {
  const bar = byId('health')
  const width = `${Math.max(0, Math.min(100, (now / full) * 100))}%`
  bar.className = healthMood(now, full)
  bar.setAttribute('aria-valuenow', now)
  bar.setAttribute('aria-valuemax', full)
  byId('blood').style.width = width
  byId('lost').style.width = width
  setText('hp', `${now} / ${full}`)
}

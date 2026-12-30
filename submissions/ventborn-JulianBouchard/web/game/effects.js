import { PART } from './parts.js'

export const HIT_MS = 800
const SHOT_MS = 600
export const CRUMBS_MS = 350
const HEALTH_BAR_MS = 4000

let hits = []
let shots = []
let crumbs = []
const wounds = new Map()

export function addHit(hit) {
  hits.push({ ...hit, since: performance.now() })
}

export function addShot(shot) {
  shots.push({ ...shot, since: performance.now() })
}

export function addCrumbs({ x, y }, mine) {
  crumbs.push({ x, y, mine, since: performance.now() })
}

export function addWound(id, healthLeft) {
  wounds.set(id, { healthLeft, until: performance.now() + HEALTH_BAR_MS })
}

export function removeShotThatHit({ part, by }) {
  if (part !== PART.spitter) return
  const index = shots.findIndex(shot => shot.by === by)
  if (index >= 0) shots.splice(index, 1)
}

export function currentHits(now) {
  hits = hits.filter(hit => now - hit.since < HIT_MS)
  return hits
}

export function currentShots(now) {
  shots = shots.filter(shot => now - shot.since < SHOT_MS)
  return shots
}

export function currentCrumbs(now) {
  crumbs = crumbs.filter(crumb => now - crumb.since < CRUMBS_MS)
  return crumbs
}

export function woundOf(id, now) {
  const wound = wounds.get(id)
  return wound && now <= wound.until ? wound : null
}

export const forgetWound = id => wounds.delete(id)

export function forgetHits() {
  hits = []
  wounds.clear()
}

export function forgetFight() {
  forgetHits()
  shots = []
}

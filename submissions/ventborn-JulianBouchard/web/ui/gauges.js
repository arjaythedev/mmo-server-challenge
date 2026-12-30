import { clamp } from '../math.js'

const UNFED_GAUGES = {
  strand: { full: 0, of: 10, isReady: false, text: 'DNA 0 of 10' },
  ring: { part: 0, steps: 0, text: 'Eat to grow' },
}

function dnaStrand({ offer, dna, dnaNeeds }) {
  if (offer.length) return { full: dnaNeeds, of: dnaNeeds, isReady: true, text: 'DNA ready' }
  return { full: dna, of: dnaNeeds, isReady: false, text: `DNA ${dna} of ${dnaNeeds}` }
}

function sizeRing({ eaten, from, to }, level, topLevel) {
  if (to === from) {
    return { part: 1, steps: 0, text: level === topLevel ? 'Fully grown' : 'Choose your leap' }
  }
  return {
    part: clamp((eaten - from) / (to - from)),
    steps: 0,
    text: `${Math.max(0, to - eaten)} food to size ${level + 2}`,
  }
}

export function landGauges(meal, level, topLevel) {
  const size = level + 1
  if (!meal) return { ...UNFED_GAUGES, size }
  return { strand: dnaStrand(meal), ring: sizeRing(meal, level, topLevel), size }
}

export function soupGauges(eaten, bitesToGrow, grown, growths) {
  const isReady = eaten >= bitesToGrow
  return {
    strand: {
      full: eaten,
      of: bitesToGrow,
      isReady,
      text: isReady ? 'Ready to grow' : `Food ${eaten} of ${bitesToGrow}`,
    },
    ring: { part: grown / growths, steps: growths, text: `Growth ${grown} of ${growths}` },
    size: 0,
  }
}

export function healthMood(now, full) {
  if (now * 4 <= full) return 'danger'
  if (now * 2 <= full) return 'hurt'
  return 'well'
}

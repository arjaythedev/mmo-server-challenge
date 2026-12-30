import { game } from '../game/state.js'
import { SOUNDS } from './sounds.js'
import { Voice } from './voice.js'

const MUTED_KEY = 'ventborn-muted'
const MASTER_LEVEL = 0.5
const MUTE_FADE = 0.03
const MURK_FADE = 1.2
const MURK_DRONES = [
  { frequency: 55, level: 0.16 },
  { frequency: 55.6, level: 0.16 },
  { frequency: 82.4, level: 0.07 },
]
const HEARING_DISTANCE = 170
const MOST_AT_ONCE = 14
const SOUND_MS = 300
const TOO_QUIET = 0.03

let audio = null
let master = null
let murk = null
let muted = localStorage.getItem(MUTED_KEY) === 'yes'
let soundEnds = []
const lastPlayed = new Map()

export const isMuted = () => muted
export const isSilent = () => !audio || muted

function startMurk() {
  murk = audio.createGain()
  murk.gain.value = 0
  murk.connect(master)
  for (const { frequency, level } of MURK_DRONES) {
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()
    oscillator.type = 'triangle'
    oscillator.frequency.value = frequency
    gain.gain.value = level
    oscillator.connect(gain)
    gain.connect(murk)
    oscillator.start()
  }
}

export function wakeSound() {
  if (audio) {
    audio.resume()
    return
  }
  audio = new AudioContext()
  master = audio.createGain()
  master.gain.value = muted ? 0 : MASTER_LEVEL
  const limiter = audio.createDynamicsCompressor()
  limiter.threshold.value = -14
  limiter.ratio.value = 8
  master.connect(limiter)
  limiter.connect(audio.destination)
  startMurk()
}

export function setMuted(shouldMute) {
  muted = shouldMute
  localStorage.setItem(MUTED_KEY, muted ? 'yes' : 'no')
  if (audio) master.gain.setTargetAtTime(muted ? 0 : MASTER_LEVEL, audio.currentTime, MUTE_FADE)
}

export function setMurk(level) {
  murk.gain.setTargetAtTime(level, audio.currentTime, MURK_FADE)
}

export const createVoice = (loudness, pitch) => new Voice(audio, master, loudness, pitch)

function loudnessFrom(x, y) {
  const distance = Math.hypot(x - game.me.x, y - game.me.y)
  return Math.max(0, 1 - distance / HEARING_DISTANCE) ** 1.5 * 0.5
}

export function play(name, { x, y, loudness = 1, pitch = 1, gap = 50 } = {}) {
  if (isSilent()) return
  const now = performance.now()
  if (now - (lastPlayed.get(name) ?? -Infinity) < gap) return
  const heardLoudness = x !== undefined && game.me ? loudness * loudnessFrom(x, y) : loudness
  soundEnds = soundEnds.filter(end => end > now)
  const isCrowded = soundEnds.length >= MOST_AT_ONCE && heardLoudness < 1
  if (heardLoudness < TOO_QUIET || isCrowded) return
  lastPlayed.set(name, now)
  soundEnds.push(now + SOUND_MS)
  SOUNDS[name](createVoice(heardLoudness, pitch))
}

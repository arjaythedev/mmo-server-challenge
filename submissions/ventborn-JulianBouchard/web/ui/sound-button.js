import { isMuted, setMuted } from '../sound/mixer.js'
import { byId } from './page.js'

const SPEAKER = [
  '....#.....',
  '...##.....',
  '####......',
  '####......',
  '####......',
  '####......',
  '...##.....',
  '....#.....',
]
const WAVES = [
  '..........',
  '........#.',
  '......#..#',
  '.......#.#',
  '.......#.#',
  '......#..#',
  '........#.',
  '..........',
]
const CROSS = [
  '..........',
  '..........',
  '......#..#',
  '.......##.',
  '.......##.',
  '......#..#',
  '..........',
  '..........',
]

function drawDots(context, rows, color) {
  context.fillStyle = color
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === '#') context.fillRect(x, y, 1, 1)
    }
  })
}

function drawSpeaker(muted) {
  const canvas = byId('soundicon')
  const context = canvas.getContext('2d')
  context.clearRect(0, 0, canvas.width, canvas.height)
  drawDots(context, SPEAKER, muted ? '#a08c84' : '#fbf1da')
  if (muted) drawDots(context, CROSS, '#ee7a62')
  else drawDots(context, WAVES, '#84d6ba')
}

function applyMuted(muted) {
  setMuted(muted)
  drawSpeaker(muted)
  const label = `Sound ${muted ? 'off' : 'on'} (M)`
  const button = byId('sound')
  button.title = label
  button.setAttribute('aria-label', label)
  button.setAttribute('aria-pressed', !muted)
}

export const toggleSound = () => applyMuted(!isMuted())

export function setUpSoundButton() {
  applyMuted(isMuted())
  byId('sound').onclick = () => {
    byId('sound').blur()
    toggleSound()
  }
}

import { EGG, has } from '../web/game/creature.js'
import { TOP_LEVEL } from '../web/game/state.js'
import { hatchBot } from './bot.js'

const [count = '300', host = '127.0.0.1:8090'] = process.argv.slice(2)
const BOTS = Number(count)
const SERVER_URL = `ws://${host}/ws`
const BOTS_PER_BEAT = 5
const BEAT_MS = 50
const REPORT_MS = 10000

const NOTHING_HAPPENED = { hits: 0, deaths: 0, eggs: 0 }
const crowd = { hunters: new Map(), tally: { ...NOTHING_HAPPENED } }
const bots = new Set()
let hatched = 0

function removeBot(bot) {
  bots.delete(bot)
  if (bots.size) return
  console.log('The world is gone')
  process.exit(1)
}

function hatchSomeBots() {
  for (let i = 0; i < BOTS_PER_BEAT && hatched < BOTS; i++) {
    bots.add(hatchBot(SERVER_URL, crowd, removeBot))
    hatched++
  }
  if (hatched === BOTS) clearInterval(hatching)
}

function countMoodsAndLevels() {
  const moods = {}
  const levels = Array(TOP_LEVEL + 1).fill(0)
  for (const { me, mind } of bots) {
    if (!me) continue
    const mood = has(me, EGG) ? 'egg' : mind.mood
    moods[mood] = (moods[mood] ?? 0) + 1
    levels[me.level]++
  }
  return { moods, levels }
}

function report() {
  const { moods, levels } = countMoodsAndLevels()
  console.log(
    JSON.stringify({
      bots: bots.size,
      moods,
      sizes: levels.join(' '),
      per10s: crowd.tally,
      cpuMs: Math.round(process.cpuUsage().user / 1000),
    }),
  )
  Object.assign(crowd.tally, NOTHING_HAPPENED)
}

const hatching = setInterval(hatchSomeBots, BEAT_MS)
setInterval(report, REPORT_MS)

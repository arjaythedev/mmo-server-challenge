import { allowNewSprites } from './art/sprites.js'
import { NO_PARTS } from './game/body.js'
import { game } from './game/state.js'
import { listenForControls } from './game/controls.js'
import { worldEvents } from './game/world-events.js'
import { connect } from './net/connection.js'
import { advanceSoup, hatchInSoup } from './soup/life.js'
import { wakeSound } from './sound/mixer.js'
import { playSurroundings } from './sound/moments.js'
import { hideExpiredNotice, tell } from './ui/notice.js'
import { byId } from './ui/page.js'
import { setUpSoundButton } from './ui/sound-button.js'
import { drawLandScene, drawStartScene } from './view/land-scene.js'
import { context, fillScreen, fitScreen, zoomTowards } from './view/screen.js'
import { drawSoupScene } from './view/soup-scene.js'

const SOCKET_URL = `${location.origin.replace(/^http/, 'ws')}/ws`

function drawFrame(now) {
  requestAnimationFrame(drawFrame)
  allowNewSprites()
  if (game.me) zoomTowards(game.me.level)
  context.imageSmoothingEnabled = false
  fillScreen('#2c1a26')
  playSurroundings(now)
  if (game.pond) {
    advanceSoup(now)
    drawSoupScene(now)
  } else if (game.me) {
    drawLandScene(now)
  } else {
    drawStartScene(now)
    return
  }
  hideExpiredNotice(now)
}

function enterWorld() {
  if (!game.link) game.link = connect(SOCKET_URL, byId('name').value, worldEvents)
}

function startFirstLife() {
  hatchInSoup({
    name: byId('name').value || 'You',
    keptSides: NO_PARTS,
    onRise(traits) {
      game.soupTraits = traits
      enterWorld()
    },
  })
  tell(
    'It is dark down here. Eat the green plants. Bite red-eyed Lurkers with your front, never show them your back.',
    9000,
  )
}

function submitName(event) {
  event.preventDefault()
  wakeSound()
  byId('name').blur()
  if (game.link || game.pond) return
  if (event.submitter?.id === 'skip' || game.soupTraits) enterWorld()
  else startFirstLife()
}

fitScreen()
addEventListener('resize', fitScreen)
setUpSoundButton()
listenForControls()
byId('form').addEventListener('submit', submitName)
requestAnimationFrame(drawFrame)

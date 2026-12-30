import { chooseByKey } from '../ui/card.js'
import { openNest } from '../ui/nest-card.js'
import { byId } from '../ui/page.js'
import { toggleSound } from '../ui/sound-button.js'
import { game } from './state.js'
import { endDrag, moveDrag, pressKey, releaseEverything, releaseKey, startDrag } from './steering.js'

function chooseCard({ code, repeat }) {
  const [, digit] = code.match(/^Digit([1-5])$/) ?? []
  if (digit && !repeat) chooseByKey(Number(digit))
}

function pressGameKey(event) {
  const { code, repeat } = event
  if ((!game.me && !game.pond) || repeat) return
  if (code.startsWith('Arrow')) event.preventDefault()
  if (code === 'KeyE') openNest()
  if (code === 'KeyM') toggleSound()
  pressKey(code)
}

function listenForDrag(view) {
  view.addEventListener('pointerdown', ({ clientX, clientY, pointerId }) => {
    startDrag(clientX, clientY)
    view.setPointerCapture(pointerId)
  })
  view.addEventListener('pointermove', ({ clientX, clientY }) => moveDrag(clientX, clientY))
  view.addEventListener('pointerup', endDrag)
  view.addEventListener('pointercancel', endDrag)
}

export function listenForControls() {
  addEventListener('keydown', chooseCard)
  addEventListener('keydown', pressGameKey)
  addEventListener('keyup', ({ code }) => releaseKey(code))
  addEventListener('blur', releaseEverything)
  listenForDrag(byId('view'))
  byId('lay').onclick = () => {
    byId('lay').blur()
    openNest()
  }
}

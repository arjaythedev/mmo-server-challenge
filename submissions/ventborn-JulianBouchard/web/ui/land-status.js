import { dietTitle } from '../game/diets.js'
import { TOP_LEVEL, bodyFor, game, lifeMark } from '../game/state.js'
import { landGauges } from './gauges.js'
import { canLayEgg } from './nest-card.js'
import { byId, setText } from './page.js'
import { LAND, showGauges, showKind } from './status-panel.js'

export function showLandStatus(now) {
  const { me, meal } = game
  const body = bodyFor(me.id)
  showGauges(landGauges(meal, me.level, TOP_LEVEL), body, now, LAND)
  showKind(dietTitle(body))
  setText('who', me.name + lifeMark(body.life))
  byId('lay').hidden = !canLayEgg()
}

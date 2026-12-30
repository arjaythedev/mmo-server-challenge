import { PARTS, RARITIES } from '../game/parts.js'
import { SOUP_BODY, bodyFor, game } from '../game/state.js'
import { sum } from '../math.js'
import { BITES_TO_GROW, GROWTHS, fullHealth } from '../soup/pond.js'
import { soupGauges } from './gauges.js'
import { SOUP, showGauges, showHealth, showKind } from './status-panel.js'

function showKeptPart(keptSides) {
  const kept = keptSides.find(side => side.kind)
  if (!kept) {
    showKind('The dark soup', '#84d6ba')
    return
  }
  const { name, color } = RARITIES[kept.rarity]
  showKind(`Kept ${name} ${PARTS[kept.kind].name}`, color)
}

export function showSoupHealth() {
  const { me } = game.pond
  showHealth({ now: Math.max(0, Math.round(me.health)), full: fullHealth(me) })
}

export function showSoupStatus(now) {
  const { me } = game.pond
  const gauges = soupGauges(me.eaten, BITES_TO_GROW, sum(me.traits), GROWTHS)
  showSoupHealth()
  showGauges(gauges, bodyFor(SOUP_BODY), now, SOUP)
  showKeptPart(me.keptSides)
}

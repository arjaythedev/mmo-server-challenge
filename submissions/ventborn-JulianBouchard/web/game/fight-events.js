import { play } from '../sound/mixer.js'
import { playHit } from '../sound/moments.js'
import { tell } from '../ui/notice.js'
import { showHealth } from '../ui/status-panel.js'
import { addHit, addShot, addWound, removeShotThatHit } from './effects.js'
import { PART, SIDE_NAMES, weaponName } from './parts.js'
import { game, isMe, nameOf } from './state.js'
import { bounceAway } from './steering.js'

const OUT_OF_EARSHOT = { x: -1e4, y: -1e4 }

function hitText({ by, part, side, blocked }) {
  const attacker = nameOf(by)
  if (part === PART.shell) return `${attacker}'s glowing Shell throws your hit back`
  if (blocked) return `Your shell blocks ${attacker}`
  return `${attacker}: ${weaponName(part)} hits your ${SIDE_NAMES[side].toLowerCase()} side`
}

function playFall(who, by) {
  if (isMe(who)) {
    play('fall', { gap: 0 })
  } else if (isMe(by)) {
    play('kill', { gap: 0 })
  } else {
    const { x, y } = game.others.get(who) ?? OUT_OF_EARSHOT
    play('kill', { x, y, gap: 300 })
  }
}

export const fightEvents = {
  health: showHealth,

  hit(hit) {
    if (game.pond) return
    const hitsMe = isMe(hit.on)
    playHit(hit)
    addHit({ ...hit, byMe: isMe(hit.by), onMe: hitsMe, sparkAngle: hit.on })
    addWound(hit.on, hit.healthLeft)
    removeShotThatHit(hit)
    if (hitsMe) tell(hitText(hit), 2500)
  },

  bounce: bounceAway,

  fell(who, by) {
    if (game.pond) return
    playFall(who, by)
    if (isMe(who)) {
      const killer = by ? nameOf(by) : 'Something'
      tell(`${killer} got you. You hatch again right here, body and size kept.`, 5000)
    } else if (isMe(by)) {
      tell(`You beat ${nameOf(who)}. Eat the meat: it gives weapons.`, 5000)
    }
  },

  shot(shot) {
    if (game.pond) return
    play('shot', isMe(shot.by) ? {} : { x: shot.x, y: shot.y, gap: 90 })
    addShot(shot)
  },
}

import { MATERIAL } from '../art/materials.js'
import { portrait } from '../art/sprites.js'
import { createBody } from '../game/body.js'
import { TRAITS } from '../game/traits.js'
import { sum } from '../math.js'
import { GROWTHS, MOST_OF_ONE_TRAIT } from '../soup/pond.js'

const PORTRAIT_SIZE = 38

function portraitWithExtra(trait, { keptSides, traits }) {
  const grownTraits = traits.map((count, i) => (i === trait ? count + 1 : count))
  return portrait(createBody({ sides: keptSides, traits: grownTraits }), MATERIAL.hero, PORTRAIT_SIZE)
}

export function growthCard(me, grow) {
  const growthsLeft = GROWTHS - sum(me.traits)
  const openTraits = [0, 1, 2, 3].filter(trait => me.traits[trait] < MOST_OF_ONE_TRAIT)
  return {
    title: `You can grow. ${growthsLeft} left before the light. Lurkers wait while you choose`,
    choices: openTraits.map(trait => ({
      key: trait + 1,
      title: TRAITS[trait].name,
      text: TRAITS[trait].text,
      picture: portraitWithExtra(trait, me),
      act: () => grow(trait),
    })),
    isMilestone: true,
  }
}

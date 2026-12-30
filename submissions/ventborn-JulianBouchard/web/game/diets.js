export const DIET = { none: 0, grazer: 1, hunter: 2, omnivore: 3 }

const THICK_HIDE = { name: 'Thick hide', text: '50 more health' }

export const DIETS = {
  [DIET.grazer]: {
    name: 'Grazer',
    text: 'Eats only plants. Finds Shell, Spines and Fin. Grows fastest',
    powers: [
      THICK_HIDE,
      { name: 'Venom blood', text: 'Whoever hits you is poisoned' },
      { name: 'Regrowth', text: 'Heal fast after 3 seconds without a hit' },
    ],
  },
  [DIET.hunter]: {
    name: 'Hunter',
    text: 'Hits 25% harder. Eats only meat, from kills. Finds Jaw, Stinger, Spitter and Fin',
    powers: [
      { name: 'Crusher', text: 'Hit 40% harder' },
      { name: 'Leech', text: 'Heal half the damage you deal' },
      { name: 'Ambush', text: 'Double damage to anyone at full health' },
    ],
  },
  [DIET.omnivore]: {
    name: 'Omnivore',
    text: 'Eats and finds everything, but needs 35% more food to grow',
    powers: [
      { name: 'Gulper', text: 'Eat from twice as far' },
      { name: 'Keen nose', text: 'DNA is at least Uncommon' },
      THICK_HIDE,
    ],
  },
}

export function dietTitle({ diet, power }) {
  if (!diet) return ''
  const { name, powers } = DIETS[diet]
  return power ? `${name}, ${powers[power - 1].name}` : name
}

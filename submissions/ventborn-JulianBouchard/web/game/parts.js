export const PART = { jaw: 1, stinger: 2, shell: 3, spines: 4, spitter: 5, fin: 6 }

const damage = amount => `${amount} damage`

export const PARTS = {
  [PART.jaw]: {
    name: 'Jaw',
    text: 'Big bite, big damage',
    glowTexts: ['Bites through 30% of a Shell', 'Bites through 60% of a Shell', 'Ignores Shells'],
    effectText: damage,
  },
  [PART.stinger]: {
    name: 'Stinger',
    text: 'Reaches far, then poisons',
    glowTexts: ['Double poison', 'Triple poison', '5 times the poison'],
    effectText: damage,
  },
  [PART.shell]: {
    name: 'Shell',
    text: 'Blocks most damage on its side',
    glowTexts: [
      'Throws back 25% of what it blocks',
      'Throws back half of what it blocks',
      'Throws back all it blocks',
    ],
    effectText: percent => `${percent}% blocked`,
  },
  [PART.spines]: {
    name: 'Spines',
    text: 'Hurts anyone who bumps this side',
    glowTexts: [
      '25% more damage to anyone bigger',
      '50% more damage to anyone bigger',
      'Double damage to anyone bigger',
    ],
    effectText: damage,
  },
  [PART.spitter]: {
    name: 'Spitter',
    text: 'Shoots by itself at the nearest creature on this side, and aims ahead of runners',
    glowTexts: ['Spit poisons a little', 'Spit poisons', 'Spit poisons badly'],
    effectText: damage,
  },
  [PART.fin]: {
    name: 'Fin',
    text: 'Turn faster and slowly heal',
    glowTexts: ['Poison does half to you', 'Poison barely hurts you', 'Poison cannot hurt you'],
    effectText: tenths => `${tenths / 10} healed a second`,
  },
}

export const RARITIES = [
  { name: 'Common', color: '#d0b080' },
  { name: 'Uncommon', color: '#8fd06a' },
  { name: 'Rare', color: '#5ab4ff' },
  { name: 'Epic', color: '#b57bff' },
  { name: 'Legendary', color: '#ffd23f' },
  { name: 'Mythic', color: '#ff4f9a' },
]
export const GLOWING_RARITY = 3

export const SIDE_NAMES = ['Front', 'Right', 'Back', 'Left']

const HEAD = 0
export const weaponName = part => (part === HEAD ? 'Head' : PARTS[part].name)

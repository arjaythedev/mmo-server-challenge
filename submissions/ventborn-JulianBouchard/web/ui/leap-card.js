import { SKIN_BY_DIET, portrait } from '../art/sprites.js'
import { createBody } from '../game/body.js'
import { DIET, DIETS } from '../game/diets.js'

const FIRST_LEAP = 1

function dietChoices({ sides, traits }, leap) {
  return [DIET.grazer, DIET.hunter, DIET.omnivore].map(diet => ({
    key: diet,
    title: DIETS[diet].name,
    text: DIETS[diet].text,
    picture: portrait(createBody({ sides, diet, traits }), SKIN_BY_DIET[diet]),
    act: () => leap(diet),
  }))
}

function powerChoices({ diet }, leap) {
  return DIETS[diet].powers.map(({ name, text }, i) => ({
    key: i + 1,
    title: name,
    text,
    act: () => leap(i + 1),
  }))
}

export function leapCard(leapNumber, body, leap) {
  if (leapNumber === FIRST_LEAP) {
    return {
      title: 'First leap. What will you be? This is for life',
      choices: dietChoices(body, leap),
      isMilestone: true,
    }
  }
  return {
    title: 'Second leap. Choose one power for life',
    choices: powerChoices(body, leap),
    isMilestone: true,
  }
}

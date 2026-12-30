import { byId } from './page.js'

let actions = new Map()

function createChoice({ key, title, text, picture, act, borderColor, titleColor }) {
  const button = document.createElement('button')
  const heading = document.createElement('b')
  button.type = 'button'
  heading.textContent = `${key}  ${title}`
  if (picture) button.append(picture)
  button.append(heading, text)
  if (borderColor) button.style.borderColor = borderColor
  if (titleColor) heading.style.color = titleColor
  button.onclick = () => {
    button.blur()
    act()
  }
  return button
}

export function showCard({ title, choices, isMilestone = false }) {
  const card = byId('card')
  const heading = document.createElement('h2')
  const row = document.createElement('div')
  heading.textContent = title
  row.append(...choices.map(createChoice))
  actions = new Map(choices.map(choice => [choice.key, choice.act]))
  card.replaceChildren(heading, row)
  card.classList.toggle('leap', isMilestone)
  card.hidden = false
}

export function hideCard() {
  byId('card').hidden = true
}

export function chooseByKey(key) {
  if (!byId('card').hidden) actions.get(key)?.()
}

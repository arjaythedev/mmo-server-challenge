export const byId = id => document.getElementById(id)

export function setText(id, text) {
  const element = byId(id)
  if (element.textContent !== text) element.textContent = text
}

const PANELS = ['join', 'status', 'mapbox']

export function showPanels(...visible) {
  for (const id of PANELS) byId(id).hidden = !visible.includes(id)
}

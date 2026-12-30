const MEAT_BIT = 0x8000
export const GARDEN_SIZE = 100
const FORGET_DISTANCE = 600

export const isMeat = id => (id & MEAT_BIT) > 0

export function replaceGarden(food, { left, top, items }, viewer) {
  for (const [id, { x, y }] of food) {
    const isInGarden = x >= left && x < left + GARDEN_SIZE && y >= top && y < top + GARDEN_SIZE
    const isFarAway = viewer && Math.hypot(x - viewer.x, y - viewer.y) > FORGET_DISTANCE
    if (isInGarden || isFarAway) food.delete(id)
  }
  for (const { id, x, y } of items) food.set(id, { x, y })
}

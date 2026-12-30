export function randomAt(x, y) {
  const wave = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return wave - Math.floor(wave)
}

const smooth = t => t * t * (3 - 2 * t)

export function noise(x, y) {
  const column = Math.floor(x)
  const row = Math.floor(y)
  const right = smooth(x - column)
  const down = smooth(y - row)
  const top = randomAt(column, row) * (1 - right) + randomAt(column + 1, row) * right
  const bottom = randomAt(column, row + 1) * (1 - right) + randomAt(column + 1, row + 1) * right
  return top * (1 - down) + bottom * down
}

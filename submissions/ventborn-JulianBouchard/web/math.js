export const TURN = 6.2832

export function clamp(value, lowest = 0, highest = 1) {
  if (value < lowest) return lowest
  if (value > highest) return highest
  return value
}

export const sum = numbers => numbers.reduce((total, number) => total + number)

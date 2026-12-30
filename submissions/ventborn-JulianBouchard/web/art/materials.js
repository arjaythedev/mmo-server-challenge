import { parseHex, parseRamp } from './color.js'

const RAMP_BY_MATERIAL = {
  water: '5d9a9c 73aeaa 8dc0b6',
  land: 'c4a271 d0b080 dcc094',
  moss: '566a3e 6d8248 8c9c58',
  deep: '12303f 1b4656 2c6470',
  high: 'a08c84 bcaa98 d8cab0',
  cliff: '3e2c38 5c4450 7e6464',
  vent: '5e3038 84443c b0643e',
  plant: '1f5444 3b8048 74a848 bfcf66',
  spot: 'c93a2c f09a34 fbe08c',
  hero: '143a58 146c80 28a096 84d6ba',
  newborn: '842c58 c04c78 ec98a4',
  grazer: '74381c b5621f de9430 f6cb6c',
  hunter: '551634 9c2440 cf4640 f08a5c',
  omnivore: '2c2e74 4a5eb0 7698dc bcd6f6',
  shell: '964a20 d08a2c f2c868',
  bone: 'b39f80 ead9b8 fbf1da',
  pupil: '1c1020 1c1020 41303f',
  flesh: '7a1c48 cf3a5c ff8070',
  egg: '8a3a5e d8607a ffa48a ffe0b4',
}

export const MATERIAL = Object.fromEntries(Object.keys(RAMP_BY_MATERIAL).map((name, index) => [name, index]))
export const RAMPS = Object.values(RAMP_BY_MATERIAL).map(parseRamp)
export const INK = parseHex('2c1a26')

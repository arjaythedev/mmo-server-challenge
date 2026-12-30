import { GARDEN_SIZE } from '../game/food.js'
import { FrameReader } from './frame-reader.js'
import { OPCODE } from './opcodes.js'

const SIDES = 4
const OFFERED_PARTS = 2

function readPlayers(reader, handlers) {
  const tick = reader.uint32()
  const count = reader.uint16()
  for (let i = 0; i < count; i++) {
    handlers.player(tick, reader.uint32(), reader.float(), reader.float(), reader.byte())
  }
}

function readLeavers(reader, handlers) {
  reader.uint32()
  const count = reader.uint16()
  for (let i = 0; i < count; i++) handlers.leave(reader.uint32())
}

function readTickEnd(reader) {
  const tick = reader.uint32()
  reader.uint32()
  return { tick, x: reader.float(), y: reader.float(), flags: reader.byte() }
}

function readGarden(reader) {
  const left = reader.byte() * GARDEN_SIZE
  const top = reader.byte() * GARDEN_SIZE
  const items = reader.list(reader.uint16(), () => ({
    id: reader.uint16(),
    x: left + reader.byte(),
    y: top + reader.byte(),
  }))
  return { left, top, items }
}

function readProgress(reader) {
  const progress = {
    eaten: reader.uint16(),
    from: reader.uint16(),
    to: reader.uint16(),
    dna: reader.byte(),
    dnaNeeds: reader.byte(),
  }
  const parts = reader.list(OFFERED_PARTS, () => ({
    kind: reader.byte(),
    rarity: reader.byte(),
    percent: reader.uint16(),
    openSides: reader.byte(),
  }))
  progress.leap = reader.byte()
  if (parts[0].kind) {
    for (const part of parts) {
      part.changes = reader.list(SIDES, () => ({ before: reader.byte(), after: reader.byte() }))
    }
  }
  progress.offer = parts.filter(part => part.kind)
  return progress
}

function readSide(reader) {
  const kindAndRarity = reader.byte()
  return { kind: kindAndRarity & 15, strength: reader.byte() / 50, rarity: kindAndRarity >> 4 }
}

function readBody(reader) {
  return {
    sides: reader.list(SIDES, () => readSide(reader)),
    diet: reader.byte(),
    power: reader.byte(),
    traits: reader.list(SIDES, () => reader.byte()),
    life: reader.byte(),
  }
}

function readHit(reader) {
  return {
    by: reader.uint32(),
    on: reader.uint32(),
    part: reader.byte(),
    side: reader.byte(),
    damage: reader.byte(),
    blocked: reader.byte() > 0,
    healthLeft: reader.byte(),
    x: reader.uint16(),
    y: reader.uint16(),
  }
}

const READERS = {
  [OPCODE.state]: readPlayers,
  [OPCODE.leave]: readLeavers,
  [OPCODE.welcome]: (reader, handlers) =>
    handlers.welcome({
      id: reader.uint32(),
      tick: reader.uint32(),
      x: reader.float(),
      y: reader.float(),
      name: reader.text(),
    }),
  [OPCODE.info]: (reader, handlers) => handlers.info(reader.uint32(), reader.text()),
  [OPCODE.hotspot]: (reader, handlers) =>
    handlers.hotspot({
      tick: reader.uint32(),
      x: reader.float(),
      y: reader.float(),
      radius: reader.float(),
    }),
  [OPCODE.tickEnd]: (reader, handlers) => handlers.tickEnd(readTickEnd(reader)),
  [OPCODE.garden]: (reader, handlers) => handlers.garden(readGarden(reader)),
  [OPCODE.picked]: (reader, handlers) => handlers.picked(reader.uint16(), reader.uint32()),
  [OPCODE.sprout]: (reader, handlers) => handlers.sprout(reader.uint16(), reader.uint16(), reader.uint16()),
  [OPCODE.progress]: (reader, handlers) => handlers.progress(readProgress(reader)),
  [OPCODE.body]: (reader, handlers) => handlers.body(reader.uint32(), readBody(reader)),
  [OPCODE.health]: (reader, handlers) => handlers.health({ now: reader.uint16(), full: reader.uint16() }),
  [OPCODE.hit]: (reader, handlers) => handlers.hit(readHit(reader)),
  [OPCODE.bounce]: (reader, handlers) => handlers.bounce(reader.float(), reader.float()),
  [OPCODE.fell]: (reader, handlers) => handlers.fell(reader.uint32(), reader.uint32()),
  [OPCODE.shot]: (reader, handlers) =>
    handlers.shot({
      by: reader.uint32(),
      x: reader.uint16(),
      y: reader.uint16(),
      angle: reader.float(),
    }),
}

export function readMessages(bytes, handlers) {
  const reader = new FrameReader(bytes)
  while (reader.hasWholeFrame()) {
    const length = reader.uint16()
    const end = reader.position + length
    READERS[reader.byte()]?.(reader, handlers)
    reader.position = end
  }
  return bytes.slice(reader.position)
}

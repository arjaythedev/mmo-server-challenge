import { readMessages } from './messages.js'
import { OPCODE } from './opcodes.js'

const LENGTH_BYTES = 2
const HEADER_BYTES = 3

function buildFrame(opcode, size) {
  const view = new DataView(new ArrayBuffer(HEADER_BYTES + size))
  view.setUint16(0, HEADER_BYTES - LENGTH_BYTES + size, true)
  view.setUint8(LENGTH_BYTES, opcode)
  return view
}

function bytesFrame(opcode, bytes) {
  const view = buildFrame(opcode, bytes.length)
  new Uint8Array(view.buffer).set(bytes, HEADER_BYTES)
  return view
}

function moveFrame(sequence, dx, dy) {
  const view = buildFrame(OPCODE.move, 12)
  view.setUint32(HEADER_BYTES, sequence, true)
  view.setFloat32(HEADER_BYTES + 4, dx, true)
  view.setFloat32(HEADER_BYTES + 8, dy, true)
  return view
}

function join(first, second) {
  const joined = new Uint8Array(first.length + second.length)
  joined.set(first)
  joined.set(second, first.length)
  return joined
}

export function connect(url, name, handlers) {
  const socket = new WebSocket(url)
  let unread = new Uint8Array(0)
  let moves = 0

  function send(frame) {
    if (socket.readyState === WebSocket.OPEN) socket.send(frame.buffer)
  }

  socket.binaryType = 'arraybuffer'
  socket.onopen = () => {
    const nameBytes = new TextEncoder().encode(name)
    send(bytesFrame(OPCODE.hello, [nameBytes.length, ...nameBytes]))
  }
  socket.onmessage = ({ data }) => {
    unread = readMessages(join(unread, new Uint8Array(data)), handlers)
  }
  socket.onclose = () => handlers.closed()

  return {
    choosePart: (index, side) => send(bytesFrame(OPCODE.decide, [index, side])),
    leap: choice => send(bytesFrame(OPCODE.leap, [choice])),
    layEgg: keptSide => send(bytesFrame(OPCODE.layEgg, [keptSide])),
    bringFromSoup: traits => send(bytesFrame(OPCODE.soup, traits)),
    chooseMyself: () => send(bytesFrame(OPCODE.chooseMyself, [])),
    move(dx, dy) {
      moves++
      send(moveFrame(moves, dx, dy))
    },
  }
}

const decoder = new TextDecoder()

export class FrameReader {
  constructor(bytes) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    this.position = 0
  }

  byte() {
    const value = this.view.getUint8(this.position)
    this.position += 1
    return value
  }

  uint16() {
    const value = this.view.getUint16(this.position, true)
    this.position += 2
    return value
  }

  uint32() {
    const value = this.view.getUint32(this.position, true)
    this.position += 4
    return value
  }

  float() {
    const value = this.view.getFloat32(this.position, true)
    this.position += 4
    return value
  }

  text() {
    const length = this.byte()
    const start = this.position
    this.position += length
    return decoder.decode(this.bytes.subarray(start, this.position))
  }

  list(length, readItem) {
    return Array.from({ length }, () => readItem())
  }

  hasWholeFrame() {
    const { bytes, position, view } = this
    if (position + 2 > bytes.length) return false
    return position + 2 + view.getUint16(position, true) <= bytes.length
  }
}

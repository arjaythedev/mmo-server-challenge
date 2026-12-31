// Every compact tip is self-contained in one UDP datagram. The stock bridge
// releases that datagram's frames in order even when other segments are lost.
export class TipReader {
  previous = null;

  read(op, body, self, show) {
    if ((op === 0x82 && body.byteLength >= 6) ||
        (op === 0xa5 && body.byteLength >= 1 && body.byteLength <= 4)) {
      this.previous = body;
      return;
    }
    const previous = this.previous;
    this.previous = null;
    if (op === 0xa5 && body.byteLength === 12) {
      show(body.getUint32(0, true), body.getUint32(4, true), body.getUint32(8, true));
      return;
    }
    if (op !== 0x87) return;
    const flags = body.getUint8(16);
    const code = flags & 0x7f;
    if (!code) return;
    const tick = body.getUint32(0, true);
    let peer;
    if (code === 0x7f && previous?.byteLength >= 1 && previous.byteLength <= 4) {
      let patch = 0;
      for (let i = 0; i < previous.byteLength; ++i) patch |= previous.getUint8(i) << (8 * i);
      peer = (self ^ patch) >>> 0;
    } else if (code >= 0x68 && code < 0x70) {
      peer = (self ^ (code - 0x67)) >>> 0;
    } else if (flags >= 0x70 && flags < 0x7f) {
      peer = 0xffff0000 + flags - 0x70;
    } else if (code >= 1 && code <= 103 && previous?.byteLength >= 6 &&
               previous.getUint32(0, true) === tick) {
      const count = previous.getUint16(4, true);
      if (code <= count && previous.byteLength === 6 + 13 * count)
        peer = previous.getUint32(6 + (count - code) * 13, true);
    }
    if (peer && peer !== self)
      show(flags & 0x80 ? peer : self, flags & 0x80 ? self : peer, tick);
  }
}

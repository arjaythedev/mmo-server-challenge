import { frameReader } from "./bridge.js";

// A guided leg is a pair of ordinary MOVE frames. The page reserves both
// sequence numbers and waits for the stop acknowledgement before steering
// again. A slow frame or shader compile cannot hold down the move key.
let socket, timer, leg;

function cancel() {
  clearTimeout(timer);
  leg = null;
}

function stop() {
  if (leg && socket.readyState === WebSocket.OPEN) socket.send(leg.stop);
  cancel();
}

// If the server catches up by simulating several ticks at once, brake on
// the measured step count too. We never invent a position or an ack.
const received = frameReader((op, frame) => {
  if (!leg || op !== 0x87 || frame.byteLength !== 18 || frame.getUint32(4, true) !== leg.seq) return;
  const tick = frame.getUint32(0, true);
  leg.first ??= tick;
  if (((tick - leg.first) >>> 0) + 1 >= leg.ticks) stop();
});

self.onmessage = ({data}) => {
  if (!socket) {
    socket = new WebSocket(data);
    socket.binaryType = "arraybuffer";
    socket.onopen = () => postMessage("open");
    socket.onclose = () => { cancel(); postMessage("close"); };
    socket.onmessage = ({data}) => {
      if (!received(data)) return socket.close();
      postMessage(data, [data]);
    };
  } else if (data === "close") {
    cancel();
    socket.close();
  } else if (socket.readyState === WebSocket.OPEN) {
    if (data instanceof ArrayBuffer) {
      // Manual steering replaces a guide. USE and table events do not.
      if (leg && new DataView(data).getUint8(2) === 2) cancel();
      socket.send(data);
    } else {
      cancel();
      leg = data;
      leg.seq = new DataView(leg.move).getUint32(3, true);
      socket.send(leg.move);
      timer = setTimeout(stop, leg.ticks * 50);
    }
  }
};

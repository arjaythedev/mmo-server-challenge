// The bridge can split a frame or group many frames in one WebSocket message.
// Only copy a partial frame. A complete message can be transferred as-is.
export function frameReader(read) {
  let tail;
  return function accept(data) {
    if (tail) {
      const joined = new Uint8Array(tail.byteLength + data.byteLength);
      joined.set(tail);
      joined.set(new Uint8Array(data), tail.byteLength);
      data = joined.buffer;
      tail = null;
    }
    const view = new DataView(data);
    let k = 0;
    while (k + 2 <= data.byteLength) {
      const n = view.getUint16(k, true);
      if (!n) return false;
      if (k + 2 + n > data.byteLength) break;
      read(view.getUint8(k + 2), new DataView(data, k + 3, n - 1));
      k += n + 2;
    }
    if (k < data.byteLength) tail = new Uint8Array(data.slice(k));
    return true;
  };
}

export function moveFrame(seq, x, y) {
  const move = new DataView(new ArrayBuffer(15));
  move.setUint16(0, 13, true);
  move.setUint8(2, 2);
  move.setUint32(3, seq, true);
  move.setFloat32(7, x, true);
  move.setFloat32(11, y, true);
  return move.buffer;
}

function direct(url) {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  return ws;
}

// One socket throughout the voyage. The WebRTC floor already has its own
// transport and movement clock. It only needs the bridge for game messages.
export function openBridge(url, stock) {
  if (!stock || typeof Worker !== "function") return direct(url);
  let worker;
  try {
    worker = new Worker(new URL("./pilot.js", import.meta.url), {type:"module"});
  } catch {
    return direct(url);
  }

  const link = {
    readyState: WebSocket.CONNECTING,
    send(data) { worker.postMessage(data, [data]); },
    guide(move, stop, ticks) { worker.postMessage({move, stop, ticks}, [move, stop]); },
    close() {
      link.readyState = WebSocket.CLOSING;
      worker.postMessage("close");
    },
  };

  function closed() {
    if (link.readyState === WebSocket.CLOSED) return;
    link.readyState = WebSocket.CLOSED;
    worker.terminate();
    link.onclose();
  }

  worker.onmessage = ({data}) => {
    if (data === "open") {
      link.readyState = WebSocket.OPEN;
      link.onopen();
    } else if (data === "close") closed();
    else link.onmessage({data});
  };
  worker.onerror = event => {
    event.preventDefault();
    if (link.readyState !== WebSocket.CONNECTING) return closed();
    // The module could not start (e.g. a host that disallows worker-src).
    worker.terminate();
    const socket = direct(url);
    link.guide = null;
    link.send = data => socket.send(data);
    link.close = () => socket.close();
    socket.onopen = () => {
      link.readyState = WebSocket.OPEN;
      link.onopen();
    };
    socket.onmessage = e => link.onmessage(e);
    socket.onclose = closed;
  };
  worker.postMessage(url.href);
  return link;
}

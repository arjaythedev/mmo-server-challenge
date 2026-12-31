// Observe both worker-owned and window-owned sockets at the browser boundary.
// A WebSocket message need not end at a game-frame boundary.
export function watchBridge(page, { open, received, sent }) {
  page.on("websocket", socket => {
    if (new URL(socket.url()).pathname !== "/ws") return;
    open?.();
    for (const [event, read] of [["framereceived", received], ["framesent", sent]]) {
      if (!read) continue;
      let pending = Buffer.alloc(0);
      socket.on(event, ({payload}) => {
        const data = pending.length ? Buffer.concat([pending, payload]) : payload;
        let offset = 0;
        while (offset + 3 <= data.length) {
          const end = offset + 2 + data.readUInt16LE(offset);
          if (end > data.length) break;
          read(data[offset + 2], data.subarray(offset + 3, end));
          offset = end;
        }
        pending = data.subarray(offset);
      });
    }
  });
}

export async function untilFrame(ready) {
  const deadline = Date.now() + 30000;
  while (!ready()) {
    if (Date.now() >= deadline) throw Error("Missing game frame for " + ready);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

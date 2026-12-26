// The WebSocket to the bridge: each message we send is one reliable message (whole frames), and the
// stream we get back can end mid-frame, so leftover bytes wait for the next message.
import { readFrames } from './proto.js';

export function connect(onFrame, onClose = () => {}) {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  let queue = [], rest = new Uint8Array(0);
  const flush = () => {
    if (!queue.length) return;
    const msg = new Uint8Array(queue.reduce((n, f) => n + f.length, 0));
    let p = 0;
    for (const f of queue) { msg.set(f, p); p += f.length; }
    queue = [];
    ws.send(msg);
  };
  ws.onopen = flush;
  ws.onmessage = (ev) => {
    const data = new Uint8Array(ev.data);
    const buf = new Uint8Array(rest.length + data.length);
    buf.set(rest);
    buf.set(data, rest.length);
    try {
      const r = readFrames(buf);
      rest = r.rest;
      for (const f of r.frames) onFrame(f);
    } catch (e) {
      ws.close(); // a malformed stream cannot be resynchronised
    }
  };
  ws.onclose = () => onClose();
  return {
    // Frames passed together travel in one WebSocket message (AIM + USE must arrive together).
    send(...frames) {
      queue.push(...frames);
      if (ws.readyState === WebSocket.OPEN) flush();
    },
    close() { ws.onclose = ws.onmessage = null; ws.close(); }, // silently: the caller handles the drop
  };
}

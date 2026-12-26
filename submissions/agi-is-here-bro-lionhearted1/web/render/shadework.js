// Shadow worker for render/shaders.js: builds the height field and the night light / water / occlusion map once, then
// marches sun rays for each new sun position the page asks for, off the main thread.
//   in:  { type: 'init', S, ground, objects, cat }            out: { type: 'statics', data: Uint8Array 400*400*4 }
//   in:  { type: 'shadow', id, sun: { dx, dy, el } }          out: { type: 'shadow', id, data: Uint8Array S*S }
import { heights, shadow, statics } from './shademaps.js';

let H = null, S = 0;
self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') {
    S = m.S; const plan = { ground: m.ground, objects: m.objects };
    H = heights(plan, m.cat, S);
    const data = statics(plan, m.cat, H, S);
    self.postMessage({ type: 'statics', data }, [data.buffer]);
  } else if (m.type === 'shadow' && H) {
    const data = shadow(H, S, m.sun, { maxCells: m.maxCells || 14 });
    self.postMessage({ type: 'shadow', id: m.id, data }, [data.buffer]);
  }
};

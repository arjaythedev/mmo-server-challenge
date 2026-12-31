// Only local, already presented tiles contribute to the floor. The
// worker keeps compressed bytes with the resident mesh. It transfers
// each set of instances once, after the corresponding geometry appears.
import { get } from "./spz-archive.js";
import { size } from "./tiles.js";

async function unpack(bytes) {
  const { tileCloud } = await import("./mirror-cloud.js");
  return tileCloud(bytes);
}

export function deckReflections(first, publish, decode = unpack) {
  const saved = new WeakMap();
  const shown = new Map();
  const jobs = [];
  let busy = false;
  async function source(name, signal, capture = false) {
    const start = first;
    first = null;
    const load = async request => new Uint8Array(await get(name+".spz", request));
    try {
      if (name === start?.name) {
        if (start.error) throw start.error;
        return start.bytes;
      }
      // The recorder keeps a frame open for at least 240 × 65 ms.
      // Reserve the second half for one fresh transfer if the first
      // stalls. Live players can keep downloading on slow connections.
      const attempt = capture && signal && AbortSignal.any
        ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : signal;
      return await load(attempt);
    } catch (error) {
      // A new heading can uncover a tile that stays in view for the
      // rest of the visit. Retry transient transport failures once.
      // Missing files and bad splat data still use the native floor.
      if (signal?.aborted || !(error instanceof TypeError || error.name==="TimeoutError" ||
          error.status===408 || error.status>=500)) throw error;
      await new Promise(done => {
        const timer = setTimeout(finish,250);
        function finish() {
          clearTimeout(timer);
          signal?.removeEventListener("abort",finish);
          done();
        }
        signal?.addEventListener("abort",finish);
      });
      signal?.throwIfAborted();
      return load(signal);
    }
  }
  function retain(mesh,tile,bytes) {
    saved.set(mesh,{tile,bytes});
  }
  function remove(key,entry) {
    shown.delete(key);
    if (entry.sent) publish({tile:key});
  }
  function release(mesh) {
    const key = saved.get(mesh)?.tile.key;
    const entry = shown.get(key);
    if (entry?.mesh === mesh) remove(key,entry);
    saved.delete(mesh);
  }
  async function work() {
    if (busy) return;
    busy = true;
    try {
      while (jobs.length) {
        const entry = jobs.shift();
        const part = saved.get(entry.mesh);
        if (!part || shown.get(part.tile.key)!==entry) continue;
        entry.started = true;
        const {x,y,key,half} = part.tile;
        try {
          const vertices = await decode(part.bytes);
          if (shown.get(key)!==entry || !vertices.length) continue;
          const pose = new Float32Array([x,0,-y,1,0,0,0,1]);
          publish({tile:key, pose, vertices, fitting:!!half});
          entry.sent = true;
        } catch (error) {
          // A bad auxiliary cloud must never tear down the deck mesh.
          if (shown.get(key)===entry)
            console.warn("Keeping a matte floor under "+key,error.message);
        } finally {
          entry.done = true;
        }
      }
    } finally {
      busy = false;
    }
  }
  function presented(resident,x,y) {
    const candidates = [];
    // Rebuild the pending queue in view order. A jump or a fast
    // sequence of turns must not leave old meshes waiting to decode.
    jobs.length = 0;
    for (const mesh of resident.values()) {
      const part = saved.get(mesh);
      if (!part) continue;
      const {x:tx,y:ty,key,half,count} = part.tile;
      // Keep a reverse view warm while space permits. A tile first
      // seen on a previous visit cannot light an unexplored room.
      const old = shown.has(key);
      if (!old && mesh.visible===false) continue;
      const east = Math.max(0,Math.abs(tx-x)-(half || size/2));
      const north = Math.max(0,Math.abs(ty-y)-(half ? 34 : size/2));
      const d = Math.hypot(east,north);
      if (d <= (old ? 768 : 640))
        candidates.push({key,mesh,count,d,hidden:mesh.visible===false});
    }
    candidates.sort((a,b) => a.hidden-b.hidden || a.d-b.d);
    // At most 60 MiB of 96-byte instances. Prefer the surfaces under
    // the eye. Keep a whole tile or none of it, including its SH4 data.
    let budget = 655360;
    const keep = new Set();
    for (const {key,mesh,count} of candidates) {
      if (count > budget) continue;
      budget -= count;
      keep.add(key);
      let entry = shown.get(key);
      if (!entry) shown.set(key,entry={mesh});
      if (!entry.started) jobs.push(entry);
    }
    for (const [key,entry] of shown) if (!keep.has(key)) remove(key,entry);
    if (jobs.length) work();
  }
  function ready() {
    for (const entry of shown.values()) if (!entry.done) return false;
    return true;
  }
  return {source,retain,release,presented,ready};
}

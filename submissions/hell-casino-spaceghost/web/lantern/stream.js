import { sight } from "./sight.js";
import { parlors } from "./fittings.js";
import { size, tiles } from "./tiles.js";

// Match fittingClip's index in fittings.js. A missing or still-loading
// model must never erase part of a guest on the native floor.
const bits = new Map(parlors.flatMap(([, , rows]) => rows)
  .map(([name], i) => [name, 1 << i]));

// Use distance to the nearest point of the square. In particular, all four
// tiles at a corner need to be ready before the player crosses the boundary.
export function neighborhood(x, y, reach, distant) {
  const result = [];
  for (let index = 0; index < tiles.length; ++index) {
    const [i, j, count] = tiles[index];
    const dx = Math.max(0, Math.abs(x - i * size) - size / 2);
    const dy = Math.max(0, Math.abs(y - j * size) - size / 2);
    const distance = Math.hypot(dx, dy);
    if (distance > reach && !distant?.[index]) continue;
    // Finish the floor under the camera first, even at a corner.
    // After that, prefer the tiles with the most projected coverage.
    const priority = distance === 0 ? Number.MAX_VALUE : distant?.[index] ?? 0;
    result.push({ key: i + "_" + j, x: i * size, y: j * size, count, distance, priority });
  }
  // The gaming wings share deck tiles with the boarding view. Open their
  // close-up models only in the rooms and their approaches. A fitting can
  // never stand in for the first tile beneath a visitor's feet.
  for (const [east, north, groups] of parlors) {
    if (Math.abs(x-east) > 656 || Math.abs(y-north) > 384) continue;
    for (const [key, tx, ty, half, count, radius] of groups) {
      const dx = Math.max(0, Math.abs(tx-x)-half);
      const dy = Math.max(0, Math.abs(ty-y)-34);
      const distance = Math.max(1, Math.hypot(dx,dy));
      if (distance <= Math.min(reach, 640))
        result.push({key, x:tx, y:ty, half, radius, count, distance, priority: 12000/(distance+16)});
    }
  }
  return result.sort((a, b) => b.priority - a.priority || a.distance - b.distance);
}

const turn = .035, motion = 18;
const viewCos = Math.cos(Math.PI/4 + turn), viewSin = Math.sin(Math.PI/4 + turn);
const diagonal = Math.SQRT2 * Math.sin(turn);

// Horizontal FOV is 90° in both engines. Test the two side planes against
// the whole tile, with room for the outer 3σ of lights and a small turn
// before the next update. Yaw zero looks north in MAP01.
export function inView(tile, x, y, yaw) {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const dx = tile.x - x, dy = tile.y - y;
  const forward = dx * s + dy * c, right = dx * c - dy * s;
  if (tile.half) {
    // A full deck tile is much wider than a cabinet. Use the distance
    // to the cone of all headings until the next selection, enlarged by
    // the diagonal of the movement tolerance. Include the cone's apex.
    const lateral = Math.abs(right);
    const radius = tile.radius + Math.SQRT2 * motion;
    if (forward * viewCos + lateral * viewSin < 0)
      return dx*dx + dy*dy <= radius*radius;
    return lateral * viewCos - forward * viewSin <= radius;
  }
  const extent = size / 2 + 128;
  // A tile behind the eye can straddle both side planes without
  // touching the view. All rays of a 90° field travel in the same
  // direction on its dominant map axis. Near a diagonal the next
  // small turn can change that axis, so keep both possibilities.
  if (Math.abs(c) - Math.abs(s) > diagonal && Math.sign(c) * dy < -extent) return false;
  if (Math.abs(s) - Math.abs(c) > diagonal && Math.sign(s) * dx < -extent) return false;
  const margin = extent * (Math.abs(c + s) + Math.abs(c - s));
  return forward + margin >= Math.abs(right);
}

// The deck always has a native background, including during a fast travel
// jump. Prioritize the new floor over loads queued for the previous room.
export function promenade(scene, makeMesh, invalidate, software, light, capture) {
  const reach = software ? 370 : 870;
  const parallel = software ? 1 : 4;
  const resident = new Map(), loading = new Map(), failed = new Set();
  const hidden = new Map();
  let visit = 0, spare = 0, lightChanged = false;
  let wanted = [], lastX, lastY, lastYaw, disposed = false;
  async function load(tile) {
    const start = visit;
    let mesh;
    try {
      const name = "deck/" + tile.key;
      let source;
      if (light) {
        const abort = new AbortController();
        mesh = {dispose:() => abort.abort()};
        loading.set(tile.key,mesh);
        source = await light.source(name,abort.signal,capture);
        if (loading.get(tile.key)!==mesh) return;
      }
      mesh = makeMesh(name,source?.slice());
      loading.set(tile.key,mesh);
      await mesh.initialized;
      if (loading.get(tile.key) !== mesh) return;
      const visible = wanted.some(t => t.key === tile.key);
      if (disposed || (!visible && (start !== visit || tile.count > spare))) {
        mesh.dispose();
        return;
      }
      if (mesh.numSplats !== tile.count || mesh.splats.getNumSh() !== 4)
        throw Error("Unexpected deck tile " + tile.key);
      mesh.position.set(tile.x / 64, 0, -tile.y / 64);
      // A turn can hide a tile while it is still decoding. Keep it
      // within the same budget as tiles that finished before the turn.
      if (!visible) {
        mesh.visible = false;
        hidden.set(tile.key, mesh);
        spare -= mesh.numSplats;
      }
      if (light) {
        light.retain(mesh,tile,source);
        if (visible) lightChanged = true;
      }
      resident.set(tile.key, mesh);
      scene.add(mesh);
      if (visible) invalidate();
    } catch (error) {
      // A cancelled request can finish after a new one for the same tile.
      if (loading.get(tile.key) !== mesh) return;
      mesh?.dispose();
      if (disposed || !wanted.some(t => t.key === tile.key)) return;
      failed.add(tile.key);
      console.warn("Using the native deck in tile", tile.key, error.message);
    } finally {
      if (loading.get(tile.key) === mesh) loading.delete(tile.key);
    }
  }
  function keepPending(tiles) {
    // Disposing a pending SplatMesh aborts its transfer and decode.
    // Reclaim the slot now even if its promise takes time to settle.
    for (const [key, mesh] of loading) {
      if (tiles.some(t => t.key === key)) continue;
      loading.delete(key);
      mesh.dispose();
    }
  }
  function pump() {
    if (disposed) return;
    for (const tile of wanted) {
      // Keep the first transfer for the floor underfoot. Overlap the
      // next four visible tiles on hardware while that floor is drawn.
      if (loading.size >= parallel) break;
      const key = tile.key;
      if (resident.has(key) || loading.has(key) || failed.has(key)) continue;
      load(tile).finally(pump);
    }
  }
  function release(mesh) {
    light?.release(mesh);
    scene.remove(mesh);
    mesh.dispose();
  }
  return {
    async prime(x, y, signal) {
      signal?.throwIfAborted();
      wanted = neighborhood(x, y, reach);
      if (!wanted.length) throw Error("Outside deck");
      // On the main thread there is no renderer worker to terminate
      // when the WAD fails. Release the pending tile immediately.
      const abort = () => keepPending([]);
      signal?.addEventListener("abort", abort);
      try {
        await load(wanted[0]);
        signal?.throwIfAborted();
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    },
    update(x, y, yaw = 0) {
      if (disposed) return;
      if (Math.abs(lastX - x) < motion && Math.abs(lastY - y) < motion &&
          Math.abs(lastYaw - yaw) < turn &&
          Math.round(lastX / size) === Math.round(x / size) &&
          Math.round(lastY / size) === Math.round(y / size)) return;
      const jumped = Math.abs(lastX - x) > size / 2 || Math.abs(lastY - y) > size / 2;
      if (jumped) ++visit;
      lastX = x;
      lastY = y;
      lastYaw = yaw;
      lightChanged = !!light;
      // The camera across the stair crest can stand just beyond MAP01.
      // Start the sector rays inside the last open bay on that landing.
      const distant = software ? null : sight(x, Math.min(y, 3743), yaw);
      wanted = neighborhood(x, y, reach, distant).filter(t => inView(t, x, y, yaw));
      if (jumped) {
        // A long corridor can keep every transfer visible across a jump.
        // Reserve the floor first, then keep visible transfers in priority order.
        const pending = wanted.filter(t => !resident.has(t.key) && (t.distance === 0 || loading.has(t.key)));
        keepPending(pending.slice(0, parallel));
      }
      // Keep the reverse view decoded while nearby. A return through the
      // same doorway should change visibility without downloading it again.
      const keep = neighborhood(x, y, reach + 128, distant);
      // A glance past a pillar can reveal a distant tile for just one
      // frame. Keep the most recently hidden tiles as space permits, but
      // never displace the visible deck or delay a jump to another room.
      // Reserve for every requested tile, including transfers in flight.
      // A nearby tile behind the camera costs nothing until first seen.
      let required = wanted.reduce((sum, t) => sum + t.count, 0), cached = 0;
      for (const [key, mesh] of resident) {
        const visible = wanted.some(t => t.key === key);
        if (mesh.visible !== visible) {
          mesh.visible = visible;
          invalidate();
        }
        if (keep.some(t => t.key === key)) {
          if (!visible) required += mesh.numSplats;
          hidden.delete(key);
        } else {
          hidden.set(key, mesh);
          cached += mesh.numSplats;
        }
      }
      const limit = software || jumped ? 0 : Math.min(300000, 1200000 - required);
      for (const [key, mesh] of hidden) {
        if (cached <= limit) break;
        cached -= mesh.numSplats;
        release(mesh);
        resident.delete(key);
        hidden.delete(key);
      }
      spare = Math.max(0, limit - cached);
      // Retry an interrupted download on the next visit.
      for (const key of failed) if (!keep.some(t => t.key === key)) failed.delete(key);
      pump();
    },
    ready: () => wanted.some(t => t.distance === 0 && resident.has(t.key)),
    presented() {
      if (!lightChanged) return;
      lightChanged = false;
      light.presented(resident,lastX,lastY);
    },
    complete: () => wanted.length > 0 && wanted.every(t => resident.has(t.key)) &&
      (!capture || !light || light.ready()),
    fittings() {
      let value = 0;
      for (const tile of wanted)
        if (tile.half && resident.has(tile.key)) value |= bits.get(tile.key);
      return value;
    },
    meshes: () => [...resident.values()].filter(m => m.visible !== false),
    dispose() {
      disposed = true;
      keepPending([]);
      for (const mesh of resident.values()) release(mesh);
      resident.clear();
      hidden.clear();
    },
  };
}

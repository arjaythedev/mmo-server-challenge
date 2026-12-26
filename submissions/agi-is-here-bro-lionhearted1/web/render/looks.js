// Player looks. A 32-bit look id picks a base character, a skin ramp and a hair ramp:
//   base = (look & 255) % BASES.length, skin = ((look >>> 8) & 255) % SKINS.length, hair = ((look >>> 16) & 255) % HAIRS.length.
// Looks 0-3 are the original four people in default colours. people.png holds each base and rank with KEY skin/hair
// colours (ramp 0); the first time a look appears its frames are remapped on a canvas and cached (the last CACHE_MAX).
//
// API
//   preloadLooks(scene, base = 'assets/')   queue people.png/json (call in preload)
//   lookTexture(scene, look, rank) -> texture key. Frames (16 x 20, feet at the bottom):
//       '<dir>_<0-3>' walk and 'jump_<dir>' with the rank headwear        (dir: down, up, left, right)
//       'bare_<dir>_<0-3>', 'bare_jump_<dir>', 'hurt', 'cheer' bare-headed, for close-up scenes
//       'face' the 38 x 38 portrait
//   loadPeople(base = 'assets/') -> Promise    DOM side: load people.png/json once (UI does this itself)
//   lookAvatar(look, rank, k = 2, frame = 'down_0') -> HTML string: the frame ('face' for the portrait) scaled k times;
//       an empty box of the right size until loadPeople has finished
//   lookFromName(name) -> look id   (the same hash everywhere, so looks never go over the network)
//   decodeLook(look) -> { base, skin, hair }
import { BASES, SKINS, HAIRS, RANKS_BUILT } from './looktables.js';

const CACHE_MAX = 64, W = 16, H = 20, F = 38, FRAMES = [];
for (const d of ['down', 'up', 'left', 'right']) for (const k of ['0', '1', '2', '3']) FRAMES.push(`${d}_${k}`, `bare_${d}_${k}`);
for (const d of ['down', 'up', 'left', 'right']) FRAMES.push(`jump_${d}`, `bare_jump_${d}`);
FRAMES.push('hurt', 'cheer');
const cache = new Map();   // texture key -> true, least recently used first

export function preloadLooks(scene, base = 'assets/') { if (!scene.textures.exists('people')) scene.load.atlas('people', base + 'people.png', base + 'people.json'); }

export function decodeLook(look) {
  look >>>= 0;
  return { base: (look & 255) % BASES.length, skin: ((look >>> 8) & 255) % SKINS.length, hair: ((look >>> 16) & 255) % HAIRS.length };
}

export function lookFromName(name) {   // FNV-1a
  let h = 0x811c9dc5;
  name = String(name).trim().toLowerCase();                       // "ACME AI" and "acme ai" look the same
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

const hex = h => parseInt(h, 16);
function recolour(cx, w, h, skin, hair) {
  if (!skin && !hair) return;
  const m = new Map();
  SKINS[0].forEach((k, i) => m.set(hex(k), hex(SKINS[skin][i])));
  HAIRS[0].forEach((k, i) => m.set(hex(k), hex(HAIRS[hair][i])));
  const id = cx.getImageData(0, 0, w, h), p = id.data;
  for (let i = 0; i < p.length; i += 4) {
    if (!p[i + 3]) continue;
    const v = m.get((p[i] << 16) | (p[i + 1] << 8) | p[i + 2]);
    if (v !== undefined) { p[i] = v >> 16; p[i + 1] = (v >> 8) & 255; p[i + 2] = v & 255; }
  }
  cx.putImageData(id, 0, 0);
}
const rankOf = r => RANKS_BUILT.includes(r) ? r : RANKS_BUILT[Math.min(RANKS_BUILT.length - 1, Math.max(0, r | 0))];

/** All frames of one look and rank on a canvas: the 16 x 20 frames in a row, the portrait under them. */
function lookCanvas(img, frameOf, look, rank) {
  const { base, skin, hair } = decodeLook(look), r = rankOf(rank);
  const cv = document.createElement('canvas'); cv.width = FRAMES.length * W; cv.height = H + F;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  FRAMES.forEach((f, i) => { const s = frameOf(`l${base}_r${r}_${f}`); cx.drawImage(img, s.x, s.y, W, H, i * W, 0, W, H); });
  const s = frameOf(`l${base}_r${r}_face`); cx.drawImage(img, s.x, s.y, F, F, 0, H, F, F);
  recolour(cx, cv.width, cv.height, skin, hair);
  return cv;
}

export function lookTexture(scene, look, rank = 0) {
  const { base, skin, hair } = decodeLook(look), key = `look_${base}_${skin}_${hair}_${rankOf(rank)}`, tm = scene.textures;
  if (tm.exists(key)) { cache.delete(key); cache.set(key, true); return key; }
  const src = tm.get('people'), cv = lookCanvas(src.getSourceImage(), n => { const f = src.get(n); return { x: f.cutX, y: f.cutY }; }, look, rank);
  const t = tm.addCanvas(key, cv);
  FRAMES.forEach((f, i) => t.add(f, 0, i * W, 0, W, H));
  t.add('face', 0, 0, H, F, F);
  cache.set(key, true);
  if (cache.size > CACHE_MAX) {          // drop the least recently asked-for look that no sprite shows any more
    for (const k of cache.keys()) {
      if (k === key) continue;
      if (!scene.sys.game.scene.scenes.some(sc => sc.children?.list.some(o => o.texture?.key === k))) { cache.delete(k); tm.remove(k); break; }   // in use in any scene (the paused city too) stays
    }
  }
  return key;
}

// ---- DOM avatars ----
let people = null, loading = null;
const urls = new Map();   // `${look}|${rank}|${frame}` -> data URL
export function loadPeople(base = 'assets/') {
  return loading ||= Promise.all([
    fetch(base + 'people.json').then(r => r.json()),
    new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = base + 'people.png'; }),
  ]).then(([j, img]) => (people = { img, frames: j.frames }));
}

export function lookAvatar(look, rank = 0, k = 2, frame = 'down_0') {
  const face = frame === 'face', w = face ? F : W, h = face ? F : H;
  const box = `display:inline-block;flex:none;width:${w * k}px;height:${h * k}px`;
  if (!people) return `<i class="ui-av" style="${box}"></i>`;
  const id = `${look >>> 0}|${rankOf(rank)}|${frame}`;
  let url = urls.get(id);
  if (!url) {
    const all = lookCanvas(people.img, n => people.frames[n].frame, look, rank), i = FRAMES.indexOf(frame);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(all, face ? 0 : Math.max(0, i) * W, face ? H : 0, w, h, 0, 0, w, h);
    url = cv.toDataURL();
    if (urls.size > 256) urls.delete(urls.keys().next().value);
    urls.set(id, url);
  }
  return `<img class="ui-av" alt="" src="${url}" style="${box};image-rendering:pixelated">`;
}

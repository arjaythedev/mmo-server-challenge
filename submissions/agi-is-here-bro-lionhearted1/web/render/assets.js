// Preload the atlas (Phaser reads the Aseprite json-hash directly) and make the few code-drawn textures.
// Art scale: 16 art px per 25-unit world cell, drawn at 1x. K converts world units to art px.
import { applyRoomShade } from './shaders.js';
import { CUSTOM_MEMES } from './memes_custom.js';
export const K = 16 / 25;
export function preloadAssets(scene, base = 'assets/') {
  scene.load.atlas('atlas', base + 'atlas.png', base + 'atlas.json');
  scene.load.atlas('vehicles', base + 'vehicles.png', base + 'vehicles.json'); scene.load.json('vehicles_meta', base + 'vehicles_meta.json');   // traffic.js
  if (!scene.textures.exists('people')) scene.load.atlas('people', base + 'people.png', base + 'people.json');   // player looks (looks.js)
  scene.load.json('catalog', base + 'catalog.json');
  scene.load.spritesheet('ui', base + 'ui/icons.png', { frameWidth: 16, frameHeight: 16 });   // HUD icons + emote bubbles
  scene.load.json('uiicons', base + 'ui/icons.json');
  scene.load.spritesheet('memes', base + 'memes.png', { frameWidth: 28, frameHeight: 28 });   // memes.js
  if (CUSTOM_MEMES.length) scene.load.spritesheet('memes_hd', base + 'memes_hd.png', { frameWidth: 96, frameHeight: 96 });   // sharp custom memes
  scene.load.bitmapFont('pixel', base + 'fonts/pixel.png', base + 'fonts/pixel.xml');   // Kenney Pixel, 16 px native (9 px tall)
  scene.load.bitmapFont('mini', base + 'fonts/mini.png', base + 'fonts/mini.xml');      // Kenney Mini, 8 px native (7 px tall)
}
function canvas(scene, key, w, h, fn) {
  if (scene.textures.exists(key)) return;
  const t = scene.textures.createCanvas(key, w, h); fn(t.getContext(), w, h); t.refresh(); return t;
}
/** Split every swaying tree into two atlas frames ('<name>#top' sways, '<name>#low' stays) once the atlas is loaded. */
export function addSwayFrames(scene, catalog) {
  const tex = scene.textures.get('atlas');
  for (const [n, c] of Object.entries(catalog)) {
    if (!c.sway || tex.has(n + '#top')) continue;
    const f = tex.get(n), H = c.h * 16, W = c.w * 16;
    tex.add(n + '#top', 0, f.cutX, f.cutY, W, c.sway); tex.add(n + '#low', 0, f.cutX, f.cutY + c.sway, W, H - c.sway);
  }
}
export function createTextures(scene) {
  canvas(scene, 'puff', 2, 2, c => { c.fillStyle = '#fbf5e6'; c.fillRect(0, 0, 2, 2); });
  canvas(scene, 'shadow', 12, 4, c => {            // hard-edged pixel shadow, alpha applied by the sprite
    c.fillStyle = '#1e1432'; [[3, 9], [1, 11], [1, 11], [3, 9]].forEach(([a, b], y) => c.fillRect(a, y, b - a, 1));
  });
  canvas(scene, 'ring', 14, 5, c => {             // rank ring at the feet (white, tinted per rank)
    c.fillStyle = '#ffffff'; [[3, 11], [1, 3], [11, 13], [1, 3], [3, 11]].forEach(([a, b], y) => { if (y === 0 || y === 4) c.fillRect(a, y, b - a, 1); else { c.fillRect(1, y, 2, 1); c.fillRect(11, y, 2, 1); } });
  });
  canvas(scene, 'glow', 32, 32, (c, w, h) => {
    const g = c.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, w / 2); g.addColorStop(0, 'rgba(255,230,140,.9)'); g.addColorStop(1, 'rgba(255,230,140,0)');
    c.fillStyle = g; c.fillRect(0, 0, w, h);
  });
  const g = canvas(scene, 'grade', 256, 256, (c, w, h) => {   // the cosy colour grade: warm tint + soft vignette, drawn once
    c.fillStyle = 'rgba(255,200,120,.09)'; c.fillRect(0, 0, w, h);
    const r = c.createRadialGradient(w / 2, h / 2, w * 0.30, w / 2, h / 2, w * 0.75); r.addColorStop(0, 'rgba(40,30,80,0)'); r.addColorStop(1, 'rgba(40,30,80,.42)');
    c.fillStyle = r; c.fillRect(0, 0, w, h);
  });
  if (g) g.setFilter(Phaser.Textures.FilterMode.LINEAR);      // smooth gradient, not blocky
}

/** The cosy colour grade (ART_GUIDE.md section 5b) as GPU camera effects: one shader pass, no per-pixel JavaScript.
 *  Warm golden highlights, slightly cool shadows, a touch more colour, and a soft vignette. Returns false when the
 *  renderer has no post-FX (Canvas renderer); the caller can fall back to the overlay image. */
export function applyGrade(cam, on) {
  const r = grade(cam, on);
  applyRoomShade(cam);                // room lighting (render/shaders.js) for the HQ, pitch, poach and duel scenes; follows its own setting
  return r;
}
function grade(cam, on) {
  if (!cam.postFX) return false;
  cam.postFX.clear();
  if (!on) return true;
  const cm = cam.postFX.addColorMatrix();
  cm.saturate(0.08);
  cm.multiply([                       // golden lights (red + green together, never pinker), shadows lifted towards blue
    1.02, 0.02, 0.00, 0, 0,
    0.00, 1.03, 0.00, 0, 0,
    0.00, 0.00, 0.90, 0, 12,
    0, 0, 0, 1, 0,
  ]);
  cam.postFX.addVignette(0.5, 0.5, 0.88, 0.32);
  return true;
}

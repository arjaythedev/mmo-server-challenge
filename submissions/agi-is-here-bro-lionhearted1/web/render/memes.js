// Meme reactions: the images in assets/memes_custom/, packed into assets/memes.png (28 x 28, 3 frames each) and
// assets/memes_hd.png by the art branch's build_memes.py, with mood tags and short captions. Every scene that calls preloadAssets has them.
//   memePop(scene, x, y, idOrMood, { caption, scale, follow, depth, life, seed }) -> container (pops in, wobbles, floats out)
//     idOrMood: a meme id ('rocket') or a mood ('cheer' | 'gasp' | 'win' | 'lose' | 'ahead' | 'behind' | 'neutral')
//     caption: true = the meme's own caption, a string = your own (ASCII), false/omitted = none
//     follow: any object with x and y (a sprite), the meme rides above it; seed: picks the meme for a mood (deterministic)
//   memeFor(mood, seed) -> id      MEMES: [{ id, row, moods, caption }]      EMOTE_MEMES: the emote bar (8, or up to 10 with your own), keys 1-9, 0
//   comicBubble(scene, str, { x, y, tailTo, fill, line, tint, font, depth }) -> container: a pixel speech bubble with a tail
import { PAL } from './scenekit.js';
import { CUSTOM_MEMES, CUSTOM_BAR, USE_DRAWN } from './memes_custom.js';   // your own images (assets/memes_custom/, see build_memes.py)

export const MEME_SIZE = 28, MEME_FRAMES = 3;
const DRAWN = [   // AI-made pixel memes, archived (build_memes.py USE_DRAWN)
  ['wojak', 'neutral behind', 'IT IS WHAT IT IS'], ['crying', 'lose gasp behind', 'MY RUNWAY'], ['doomer', 'gasp lose', 'WE ARE SO BACK? NO'],
  ['bloomer', 'cheer win', 'WE ARE SO BACK'], ['npc', 'neutral', 'SYNERGY.EXE'], ['chad', 'win ahead cheer', 'YES I RAISED'],
  ['smug_frog', 'win ahead', 'CALLED IT'], ['galaxy_brain', 'cheer', 'BIG BRAIN'], ['clown', 'gasp lose', 'PRE-REVENUE'],
  ['sweating', 'behind gasp', 'PIVOT OR PANIC'], ['this_is_fine', 'gasp lose behind', 'THIS IS FINE'], ['money_eyes', 'cheer win', 'TAKE MY MONEY'],
  ['skull', 'lose gasp', 'I AM DEAD'], ['rocket', 'cheer ahead win', 'TO THE MOON'], ['crash_chart', 'gasp lose behind', 'NUMBER GO DOWN'],
  ['mind_blown', 'cheer win', 'MIND BLOWN'],
];
export const MEMES = [...(USE_DRAWN ? DRAWN : []), ...CUSTOM_MEMES].map(([id, moods, caption, hd], row) => ({ id, row, moods: moods.split(' '), caption, ...(hd != null && { hd }) }));   // hd: row in memes_hd.png
const BY_ID = Object.fromEntries(MEMES.map(m => [m.id, m]));
export const EMOTE_MEMES = (USE_DRAWN ? [...CUSTOM_BAR, 'rocket', 'money_eyes', 'chad', 'smug_frog', 'this_is_fine', 'crying', 'clown', 'skull'] : CUSTOM_BAR).slice(0, 10);

/** A meme for a mood, picked by seed so every client shows the same one. Unknown moods fall back to 'neutral'. */
export function memeFor(mood, seed = 0) {
  const pool = MEMES.filter(m => m.moods.includes(mood)), list = pool.length ? pool : MEMES.filter(m => m.moods.includes('neutral'));
  return list[((seed | 0) % list.length + list.length) % list.length].id;
}

/** Pixel speech bubble: rounded box, 1 px outline, a tail pointing at tailTo (or straight down), text centred. */
export function comicBubble(scene, str, { x = 0, y = 0, tailTo = null, fill = PAL.cream, line = PAL.ol, tint = PAL.ol, font = 'mini', depth = 80 } = {}) {
  const t = scene.add.bitmapText(0, 0, font, str).setTint(tint), ink = inkBounds(scene, font, str);
  const w = ink.w + 6, h = ink.h + 4, x0 = Math.round(x - w / 2), y0 = Math.round(y - h);
  t.setPosition(3 - ink.x, 2 - ink.y);                                              // the letters' ink sits exactly in the middle
  const g = scene.add.graphics();
  g.fillStyle(line).fillRect(1, 0, w - 2, h).fillRect(0, 1, w, h - 2);              // outline with notched corners
  g.fillStyle(fill).fillRect(1, 1, w - 2, h - 2);
  const tx = Math.max(3, Math.min(w - 4, Math.round((tailTo ? tailTo.x : x) - x0))), dy = tailTo ? Math.max(2, Math.min(4, Math.round(tailTo.y - (y0 + h)))) : 3;
  for (let i = 0; i < dy; i++) {                                                     // the tail: a stepped wedge, outlined
    const half = Math.max(0, 2 - i), lean = tailTo ? Math.sign(tailTo.x - (x0 + tx)) * Math.min(i, 1) : 0;
    g.fillStyle(line).fillRect(tx - half - 1 + lean, h - 1 + i, half * 2 + 3, 1);
    if (half * 2 + 1 > 0 && i < dy - 1) g.fillStyle(fill).fillRect(tx - half + lean, h - 1 + i, half * 2 + 1, 1);
  }
  const c = scene.add.container(x0, y0, [g, t]).setDepth(depth);
  c.rect = { x: x0, y: y0, w, h: h + dy }; c.w = w; c.h = h;
  return c;
}

/** The pixels a bitmap-font string really covers: each glyph's opaque pixels, read once from the font texture (the
 *  glyph boxes carry blank spacing rows and columns, so offsets and advances alone are off by a pixel). */
const INK = new Map();
function glyphInk(scene, font, g) {
  const key = font + ':' + g.x + ',' + g.y; let v = INK.get(key);
  if (v) return v;
  const img = scene.textures.get(scene.cache.bitmapFont.get(font).texture).getSourceImage(), cv = document.createElement('canvas');
  cv.width = g.width; cv.height = g.height; const cx = cv.getContext("2d"); cx.drawImage(img, g.x, g.y, g.width, g.height, 0, 0, g.width, g.height);
  const d = cx.getImageData(0, 0, cv.width, cv.height).data; let l = 99, r = -1, t = 99, b = -1;
  for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) if (d[(y * cv.width + x) * 4 + 3] > 0) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
  v = r < 0 ? null : { l, r, t, b }; INK.set(key, v); return v;
}
function inkBounds(scene, font, str) {
  const chars = scene.cache.bitmapFont.get(font).data.chars;
  let x = 0, l = Infinity, r = -Infinity, top = Infinity, bot = -Infinity, prev = null;
  for (const ch of str) {
    const code = ch.codePointAt(0), g = chars[code]; if (!g) continue;
    if (prev !== null && g.kerning?.[prev]) x += g.kerning[prev];
    const k = g.width && g.height ? glyphInk(scene, font, g) : null;
    if (k) { l = Math.min(l, x + g.xOffset + k.l); r = Math.max(r, x + g.xOffset + k.r); top = Math.min(top, g.yOffset + k.t); bot = Math.max(bot, g.yOffset + k.b); }
    x += g.xAdvance; prev = code;
  }
  return l > r ? { x: 0, y: 0, w: 1, h: 1 } : { x: l, y: top, w: r - l + 1, h: bot - top + 1 };
}

/** Pop a meme above a point (or above `follow`); returns the container. It removes itself after `life` ms. */
export function memePop(scene, x, y, idOrMood, { caption = false, scale = 1, follow = null, depth = 7e4, life = 1800, seed = 0 } = {}) {
  const m = BY_ID[idOrMood] || BY_ID[memeFor(idOrMood, seed)];
  const hd = m.hd != null && scene.textures.exists('memes_hd');
  const tex = hd && scene.textures.get('memes_hd');
  if (tex && !tex.smooth) { tex.setFilter(Phaser.Textures.FilterMode.LINEAR); tex.smooth = true; }   // photos stay soft, not pixelated
  const spr = hd ? scene.add.image(0, 0, 'memes_hd', m.hd).setOrigin(0.5, 1).setDisplaySize(MEME_SIZE, MEME_SIZE)
    : scene.add.image(0, 0, 'memes', m.row * MEME_FRAMES).setOrigin(0.5, 1);
  const parts = [spr];
  const cap = caption === true ? m.caption : caption || '';
  if (cap) {
    const t = scene.add.bitmapText(0, 0, 'mini', cap).setTint(PAL.white), ink = inkBounds(scene, 'mini', cap), w = ink.w + 4;
    const plate = scene.add.graphics().fillStyle(PAL.ol).fillRect(-(w >> 1) - 1, -39, w + 2, 10).fillStyle(PAL.ink).fillRect(-(w >> 1), -38, w, 8);
    t.setPosition(-(w >> 1) + 2 - ink.x, -38 + ((8 - ink.h) >> 1) - ink.y); parts.push(plate, t);
  }
  const c = scene.add.container(Math.round(x), Math.round(y), parts).setDepth(depth).setScale(0.5 * scale);
  c.meme = m.id; const top = (cap ? 39 : 28) * scale; c.rect = { x: Math.round(x) - 14 * scale, y: Math.round(y) - top, w: 28 * scale, h: top };
  const t0 = scene.time.now, step = () => {
    if (!c.active) return scene.events.off('update', step);
    const a = scene.time.now - t0, k = a < 60 ? 0.5 : a < 120 ? 1.25 : 1;                   // pop: half, overshoot, settle
    c.setScale(k * scale);
    if (!hd) spr.setFrame(m.row * MEME_FRAMES + Math.floor(a / 180) % MEME_FRAMES);
    const fx = follow ? follow.x : x, fy = follow ? follow.y : y, out = Math.max(0, a - (life - 320)) / 320;
    c.setPosition(Math.round(fx), Math.round(fy - out * 8)).setAlpha(1 - out);
    c.rect.x = Math.round(fx) - 14 * scale; c.rect.y = Math.round(fy) - top;
    if (a >= life) { scene.events.off('update', step); c.destroy(); }
  };
  scene.events.on('update', step); scene.events.once('shutdown', () => { scene.events.off('update', step); });
  return c;
}

export const overlaps = (a, b, pad = 1) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

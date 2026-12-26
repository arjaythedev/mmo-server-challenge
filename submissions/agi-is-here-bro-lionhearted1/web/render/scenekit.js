// Small helpers shared by the close-up scenes (pitch, poach): integer camera fit, pixel-font text, outlined boxes.
// Everything uses the city's palette (the Kenney packs' colours) and the same people sprites.
export const PAL = {
  ol: 0x3f2631, ink: 0x262b44, plum: 0x3d212d, slate: 0x52607c, steel: 0x8b9bb4, mist: 0xc0cbdc, white: 0xffffff, cream: 0xe9d4d0,
  sand: 0xc19c94, wood: 0x97695a, woodDk: 0x7b4d3e, brick: 0xc34b35, brickDk: 0x7a3123, red: 0xe84537, coral: 0xf28462,
  gold: 0xfdbe53, amber: 0xe38628, green: 0x84c669, greenDk: 0x479f4a, blue: 0x3d5782, sky: 0x4f749c, cyan: 0x76e4ff, navy: 0x5a6988,
};
/** Fit a W x H virtual canvas to the window with an integer zoom (crisp pixels), centred. */
export function fitCamera(scene, W, H) {
  const apply = () => { const c = scene.cameras.main; c.setZoom(Math.max(1, Math.floor(Math.min(scene.scale.width / W, scene.scale.height / H)))); c.centerOn(W / 2, H / 2); };
  apply(); scene.scale.on('resize', apply); scene.events.once('shutdown', () => scene.scale.off('resize', apply));
}
/** Pixel-font text ('pixel' 9 px tall or 'mini' 7 px tall), tinted. */
export function text(scene, x, y, str, { font = 'pixel', tint = PAL.white, ox = 0, oy = 0, depth = 0 } = {}) {
  return scene.add.bitmapText(Math.round(x), Math.round(y), font, str).setOrigin(ox, oy).setTint(tint).setDepth(depth);
}
/** Filled box with a 1 px outline in the packs' outline colour. */
export function box(g, x, y, w, h, fill, line = PAL.ol) { g.fillStyle(line).fillRect(x - 1, y - 1, w + 2, h + 2); g.fillStyle(fill).fillRect(x, y, w, h); return g; }
/** Speech bubble behind a text object; returns the graphics. */
export function bubble(scene, txt, fill, line, depth) {
  const b = txt.getTextBounds().global, g = scene.add.graphics().setDepth(depth);
  box(g, Math.round(b.x) - 3, Math.round(b.y) - 2, Math.round(b.width) + 6, Math.round(b.height) + 4, fill, line);
  return g;
}

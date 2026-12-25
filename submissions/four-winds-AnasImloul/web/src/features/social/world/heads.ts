// Over people's heads: speech bubbles for say lines, and the pack's emote bubbles that pop in with a bounce, bob,
// and fade. Both follow whoever they belong to as they walk.

import type { Context } from '../../../core/context.js';
import { uiSheetPath, SPRITE_SCALE, sheet } from '../../../render/sprites.js';
import { bubble, labelPx } from '../../../render/worldtext.js';
import { UNIT } from '../../../world/grid.js';

const SAY_MS = 6000, EMOTE_MS = 2600, POP_MS = 260, K = SPRITE_SCALE;
/** Game px from where someone stands to the top of their head. */
const HEAD = 17 * K;

interface Said { text: string; until: number }
interface Shown { emote: number; at: number }

export function installHeads({ bus, render, commands }: Context): void {
  const said = new Map<number, Said>(), shown = new Map<number, Shown>();

  bus.on('social:said', ({ id, text }) => said.set(id, { text, until: performance.now() + Math.min(SAY_MS + text.length * 40, 9000) }));
  bus.on('social:emote', ({ id, emote }) => shown.set(id, { emote, at: performance.now() }));
  bus.on('ninjas:left', ({ id }) => { said.delete(id); shown.delete(id); });

  render.overlay(5, ({ g, now, dpr, zoom, sx, sy }) => {
    const lp = labelPx(dpr);
    for (const [id, s] of said) {
      if (now > s.until) { said.delete(id); continue; }
      const p = commands.run('ninjas.at', id);
      if (!p) continue;
      const left = s.until - now;
      g.globalAlpha = left < 400 ? left / 400 : 1;
      bubble(g, s.text, sx(p[0] * UNIT), sy(p[1] * UNIT - HEAD) - 22 * lp - (shown.has(id) ? 18 * zoom : 0));
      g.globalAlpha = 1;
    }
    for (const [id, e] of shown) {
      const t = now - e.at;
      if (t > EMOTE_MS) { shown.delete(id); continue; }
      const p = commands.run('ninjas.at', id), img = sheet(uiSheetPath(`Emote/emote${e.emote + 1}.png`));
      if (!p || !img) continue;
      const pop = t < POP_MS ? popScale(t / POP_MS) : 1, bob = Math.sin(t / 180) * 1.2 * zoom;
      const k = Math.max(2, Math.round(zoom * K * 0.6)) * pop, w = img.naturalWidth * k, h = img.naturalHeight * k;
      const x = sx(p[0] * UNIT), y = sy(p[1] * UNIT - HEAD) - 20 * lp + bob;
      g.globalAlpha = t > EMOTE_MS - 350 ? (EMOTE_MS - t) / 350 : 1;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, Math.round(x - w / 2), Math.round(y - h), Math.round(w), Math.round(h));
      g.globalAlpha = 1;
    }
  });
}

/** 0 to 1 over the pop: grows past full size and settles back. */
function popScale(t: number): number {
  if (t < 0.6) return 0.3 + (t / 0.6) * 1.0;
  return 1.3 - ((t - 0.6) / 0.4) * 0.3;
}

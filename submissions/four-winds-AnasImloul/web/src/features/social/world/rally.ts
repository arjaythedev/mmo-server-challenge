// A clan rally in the world: a beacon (rings pulsing out in the clan's colour, a light pillar and the clan's flag
// flapping) where a clanmate pinged, and an arrow on the edge of the screen pointing to it, with who called and how
// far it is. The ping itself (X) aims at the mouse, or where you stand.

import type { Point } from '../../../content/data.js';
import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { esc } from '../../../core/dom.js';
import type { Painter } from '../../../render/painter.js';
import { ninjaArt, SPRITE_SCALE } from '../../../render/sprites.js';
import { label, labelPx } from '../../../render/worldtext.js';
import { GRID, UNIT } from '../../../world/grid.js';
import type { Chat } from '../model.js';

declare module '../../../core/commands.js' {
  interface GameCommands { rally: () => void }
}

const K = SPRITE_SCALE;
const FLAGS = ['red', 'blue', 'green', 'yellow'].map((c) => { const i = new Image(); i.src = ninjaArt(`flags/flag-${c}.png`); return i; });
/** How recent the mouse must be to aim the ping, in ms. */
const AIM_FRESH = 20000, EDGE = 46;
/** World units per pace, for the distance on the arrow. */
const PACE = 25;

export function installRally({ bus, store, render, commands, input, game, ui, effects }: Context, chat: Chat): void {
  const me = store.state.player, rally = store.state.rally;
  const colour = () => clanOf(game, me.clan).colour;
  const ready = () => FLAGS[me.clan & 3]!.complete && FLAGS[me.clan & 3]!.naturalWidth > 0;

  commands.register('rally', () => {
    if (!me.joined) return;
    const aim = input.aim, size = GRID * 25;
    let at: Point | null = aim && performance.now() - aim.at < AIM_FRESH ? render.toWorld(aim.x, aim.y) : null;
    at ??= commands.run('ninjas.at', me.id) ?? null;
    if (!at) return;
    chat.rally(Math.min(size, Math.max(0, at[0])), Math.min(size, Math.max(0, at[1])));
  });

  bus.on('social:rally', ({ ping, mine }) => {
    const x = ping.x * UNIT, y = ping.y * UNIT;
    effects.ring(x, y, 3, 30 * K, 0.8, colour(), 3);
    effects.pillar(x, y, 70 * K, 10 * K, 0.9, colour());
    effects.emit(18, x, y - 6 * K, { colours: [colour(), '#ffffff', '#ffe9a0'], speed: 30, lift: 60, gravity: 40, life: 0.9, size: 1, glow: true, twinkle: 10, floor: false });
    ui.notify.toast(mine ? 'You rally the clan here!' : `<b>${esc(ping.name)}</b> rallies the clan!`, 'gold');
  });

  /** Rings pulsing out on the ground. */
  render.add('ground', 45, (f) => {
    for (const p of rally.pings) {
      if (f.now > p.until) continue;
      const x = p.x * UNIT, y = p.y * UNIT, fade = Math.min(1, (p.until - f.now) / 800);
      for (let i = 0; i < 3; i++) {
        const t = ((f.now - p.at) / 1200 + i / 3) % 1;
        ring(f.g, x, y, (6 + t * 26) * K, colour(), (1 - t) * 0.8 * fade);
      }
      ring(f.g, x, y, 6 * K, '#ffffff', 0.7 * fade);
    }
  });

  /** The clan's flag planted on the spot, flapping. */
  render.add('sprites', 45, (f) => {
    if (!ready()) return;
    const img = FLAGS[me.clan & 3]!;
    for (const p of rally.pings) {
      if (f.now > p.until) continue;
      const x = p.x * UNIT, y = p.y * UNIT, frame = Math.floor(f.now / 140) % 4, k = K * 1.5;
      f.sprites.push({ base: y, paint: (g) => { g.imageSmoothingEnabled = false; g.drawImage(img, frame * 16, 0, 16, 16, Math.round(x - 4 * k), Math.round(y - 16 * k), 16 * k, 16 * k); } });
    }
  });

  /** An arrow on the screen's edge toward each ping off screen, or bobbing over it when it's in view. */
  render.overlay(20, ({ g, now, dpr, zoom, sx, sy }) => {
    if (!rally.pings.length) return;
    const W = innerWidth, H = innerHeight, lp = labelPx(dpr), meAt = commands.run('ninjas.at', me.id);
    for (const p of rally.pings) {
      if (now > p.until) continue;
      const px = sx(p.x * UNIT), py = sy(p.y * UNIT), fade = Math.min(1, (p.until - now) / 800), pulse = 0.75 + 0.25 * Math.sin(now / 160);
      const far = meAt ? `${Math.round(Math.hypot(p.x - meAt[0], p.y - meAt[1]) / PACE)} paces` : '';
      g.globalAlpha = fade;
      if (px > EDGE && px < W - EDGE && py > EDGE && py < H - EDGE) {
        const top = py - 26 * K * zoom / 2 - 6 * zoom + Math.sin(now / 200) * 3 * zoom;
        arrow(g, px, top, Math.PI / 2, 8 * zoom * pulse, colour());
        label(g, p.name, px, top - 10 * zoom, '#ffe9a0');
      } else {
        const cx = W / 2, cy = H / 2, a = Math.atan2(py - cy, px - cx);
        const t = Math.min((W / 2 - EDGE) / Math.abs(Math.cos(a) || 1e-6), (H / 2 - EDGE) / Math.abs(Math.sin(a) || 1e-6));
        const ex = cx + Math.cos(a) * t, ey = cy + Math.sin(a) * t;
        arrow(g, ex, ey, a, 12 * pulse * Math.max(1, zoom / 2), colour());
        const tx = ex - Math.cos(a) * 26, ty = ey - Math.sin(a) * 26;
        label(g, p.name, tx, ty - 2 * lp, '#ffe9a0');
        if (far) label(g, far, tx, ty + 9 * lp, '#f1e6cc');
      }
      g.globalAlpha = 1;
    }
  });
}

function ring(g: Painter, x: number, y: number, r: number, colour: string, alpha: number): void {
  if (alpha <= 0) return;
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = colour;
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(x, y, r, r * 0.5, 0, 0, Math.PI * 2);
  g.stroke();
  g.restore();
}

/** A filled arrowhead at (x, y) pointing along angle a, with an ink rim. */
function arrow(g: Painter, x: number, y: number, a: number, s: number, colour: string): void {
  g.save();
  g.translate(x, y);
  g.rotate(a);
  g.beginPath();
  g.moveTo(s, 0);
  g.lineTo(-s * 0.8, -s * 0.75);
  g.lineTo(-s * 0.4, 0);
  g.lineTo(-s * 0.8, s * 0.75);
  g.closePath();
  g.fillStyle = colour;
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = '#1a1110';
  g.stroke();
  g.restore();
}

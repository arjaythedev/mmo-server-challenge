// An angry red arrow at the screen's edge toward the oni while a raid is on: to the oni itself when it is in view of
// the server's word, else to where it is (its lair while it stirs, the raided shrine while it marches), with the
// boss's face and how far it is.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { edgeSpot } from '../../render/edge.js';
import { glide } from '../../world/move.js';
import { mobAt } from '../mobs/index.js';
import { bossFaceImage, villageOf } from './art.js';
import { raidOn } from './model.js';

export function installArrow(ctx: Context): void {
  const { store, render, game } = ctx, r = store.state.raid, me = store.state.player;

  /** Where the arrow points, in world units, and whether it is the oni itself. */
  const target = (now: number): { at: Point; oni: boolean } | null => {
    const m = store.state.mobs.all.get(r.oni);
    if (m) return { at: mobAt(m, now), oni: true };
    const v = villageOf(game, r.clan);
    return { at: r.state === 'coming' ? v.lair : v.shrine, oni: false };
  };

  render.overlay(60, (o) => {
    if (!me.joined || !raidOn(r)) return;
    const t = target(o.now);
    if (!t) return;
    const [px, py] = render.toPage(t.at[0], t.at[1]), spot = edgeSpot(px, py);
    if (!spot) return;
    const mv = store.state.movement, [mx, my] = glide(mv, o.now), d = Math.hypot(t.at[0] - mx, t.at[1] - my);
    const g = o.g, pulse = 1 + 0.12 * Math.sin(o.now / 140), s = 11 * pulse;
    g.save();
    g.translate(spot.x, spot.y);
    g.save();
    g.rotate(spot.a);
    g.fillStyle = r.state === 'marching' ? '#e8321f' : '#b8462e';
    g.strokeStyle = '#2c1c19';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(s + 6, 0);
    g.lineTo(-s * 0.6, -s * 0.9);
    g.lineTo(-s * 0.2, 0);
    g.lineTo(-s * 0.6, s * 0.9);
    g.closePath();
    g.stroke();
    g.fill();
    g.restore();
    const face = bossFaceImage(game, r.boss), fx = -Math.cos(spot.a) * 26, fy = -Math.sin(spot.a) * 26;
    if (face) {
      g.imageSmoothingEnabled = false;
      g.fillStyle = '#2c1c19';
      g.fillRect(fx - 13, fy - 13, 26, 26);
      g.drawImage(face, fx - 12, fy - 12, 24, 24);
    }
    g.font = '12px m5x7, monospace';
    g.textAlign = 'center';
    const label = d >= 1000 ? `${(d / 1000).toFixed(1)}k` : `${Math.round(d)}`;
    g.fillStyle = 'rgb(14 9 8 / 0.9)';
    for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) g.fillText(label, fx + ox, fy + 24 + oy);
    g.fillStyle = '#ffb8a0';
    g.fillText(label, fx, fy + 24);
    g.restore();
  });
}

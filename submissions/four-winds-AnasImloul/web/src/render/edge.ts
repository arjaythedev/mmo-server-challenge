// Arrows at the screen's edge that point to something off screen: where along the edge they sit, clear of the HUD.

import { maybe } from '../core/dom.js';

/** The arrows stay clear of these. */
const HUD_PANELS = ['#vitals', '#corner', '#hotbar', '#topc', '#raid-bar', '#hint', '#chat', '#chatlog', '#quest-stack', '#waypoint', '#news', '#pad'];

/** The HUD's panels on the page now. */
export const hudPanels = (): HTMLElement[] => HUD_PANELS.map((q) => maybe(q)).filter((el): el is HTMLElement => !!el);

/** The spot on the screen's edge toward (x, y) in screen pixels and the angle to it, or null while (x, y) is on screen. */
export function edgeSpot(x: number, y: number): { x: number; y: number; a: number } | null {
  const wd = innerWidth, h = innerHeight;
  if (x >= 0 && y >= 0 && x <= wd && y <= h) return null;
  const cx = wd / 2, cy = h / 2, a = Math.atan2(y - cy, x - cx), m = 44;
  let k = Math.min((wd / 2 - m) / Math.abs(Math.cos(a) || 1e-6), (h / 2 - m) / Math.abs(Math.sin(a) || 1e-6));
  const panels = hudPanels().map((el) => el.getBoundingClientRect()).filter((r) => !!r.width);
  const under = (px: number, py: number) => panels.some((r) => px > r.left - 30 && px < r.right + 30 && py > r.top - 30 && py < r.bottom + 30);
  while (k > 60 && under(cx + Math.cos(a) * k, cy + Math.sin(a) * k)) k -= 6;
  return { x: cx + Math.cos(a) * k, y: cy + Math.sin(a) * k, a };
}

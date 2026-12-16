// Team quick-pings (README: PING 0xB6, PINGED 0xA6). Keys 1-4 send a preset; the server relays it to everyone within 150
// units of the pinger, the pinger too, and takes one per 2 s from each. A ping shows at the pinger's spot as an expanding
// ring and a short line in the pinger's team colour (main.js plays its tone), or as a small marker on the screen's edge
// when the spot is off screen. All but drawPings is pure: pings.test.mjs runs it in Node.
import { TEAMS } from './ui.js';
import { placeLabel, HOLD_MS, OUT_MS } from './render.js';

export const PINGS = ['', 'Queen here!', 'Yeti incoming!', 'Got a present!', 'Help!']; // by kind
export const RING_MS = 900, PING_MS = 3000, KEEP = 8, EDGE = 24; // the ring's growth, how long a ping shows, at most this many, edge inset (px at 1080p)

// The server takes one ping per player every PING_EVERY ticks (2 s). The browser mirrors it from your last sent ping
// (tick `at`, an estimate of the server's) so a press inside it can say "wait" at once; the server stays the judge.
// The wait plate holds and fades like a pop-up.
export const PING_EVERY = 40, WAIT_MS = HOLD_MS + OUT_MS;
export const pingReady = (at, tick) => !(tick - at < PING_EVERY);
// The kind for a KeyboardEvent code: the 1-4 keys (by position, so any layout), else 0.
export const pingKind = (code) => (/^(Digit|Numpad)[1-4]$/.test(code) ? +code.at(-1) : 0);
// A decoded PINGED m into the live list at time now: newest last, at most KEEP.
export function addPing(list, m, now) {
  list.push({ id: m.id, kind: m.kind, team: m.team, x: m.x, y: m.y, at: now });
  if (list.length > KEEP) list.shift();
  return list;
}
// Drops pings older than PING_MS from list, and returns what to draw for the rest: {p, t (ms since it came), x, y, edge}.
// On screen (view v {w, h, sx, sy}) at its spot; off screen, edge is set and (x, y) is where the line from the screen's
// centre to the spot meets the screen's edge, inset by m px.
export function pingMarks(list, now, v, m = EDGE) {
  for (let i = list.length - 1; i >= 0; i--) if (now - list[i].at >= PING_MS) list.splice(i, 1);
  return list.map((p) => {
    const X = v.sx(p.x), Y = v.sy(p.y), cx = v.w / 2, cy = v.h / 2, t = now - p.at;
    if (X >= 0 && X <= v.w && Y >= 0 && Y <= v.h) return { p, t, x: X, y: Y, edge: false };
    const k = Math.min((cx - m) / Math.abs(X - cx), (cy - m) / Math.abs(Y - cy)); // a 0 gives Infinity: the other side wins
    return { p, t, x: cx + (X - cx) * k, y: cy + (Y - cy) * k, edge: true };
  });
}
// The live pings over the world (v: the overlay view {w, h, k, sx, sy, placed}); the last 0.5 s of each fades. A label
// moves up clear of the frame's placed labels (render.js: your label and the arrows') and of the pings before it.
export function drawPings(g, v, list, now) {
  const u = Math.max(0.8, v.h / 1080); // font scale as in hud.js
  for (const { p, t, x, y, edge } of pingMarks(list, now, v, EDGE * u)) {
    const col = TEAMS[p.team & 3].color, fade = Math.min(1, (PING_MS - t) / 500);
    g.globalAlpha = fade; g.strokeStyle = '#12202b'; g.fillStyle = col;
    if (edge) { g.beginPath(); g.arc(x, y, 7 * u, 0, 7); g.fill(); g.lineWidth = 2 * u; g.stroke(); continue; }
    if (t < RING_MS) { // 10 to 60 units out, fading as it grows, on an ink band so it reads on its own team's paint
      g.globalAlpha = 1 - t / RING_MS; g.lineWidth = 7 * u;
      g.beginPath(); g.arc(x, y, (10 + (50 * t) / RING_MS) * v.k, 0, 7); g.stroke();
      g.strokeStyle = col; g.lineWidth = 4 * u; g.stroke();
      g.globalAlpha = fade;
    }
    g.font = `800 ${Math.round(16 * u)}px system-ui, sans-serif`; g.textAlign = 'center'; g.lineJoin = 'round';
    const txt = PINGS[p.kind], ly = v.placed ? placeLabel(v.placed, x, y - 32 * v.k, g.measureText(txt).width + 4 * u, 20 * u, -18 * u) : y - 32 * v.k;
    g.lineWidth = 4 * u; g.strokeStyle = '#fff'; g.strokeText(txt, x, ly);
    g.fillStyle = col; g.fillText(txt, x, ly);
  }
  g.globalAlpha = 1;
}

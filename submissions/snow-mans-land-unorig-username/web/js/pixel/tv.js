// The TV cabinet and the plugged-in pad that frame the title screen. The pad mirrors your input: WASD / arrows press the
// d-pad, Space or left click A (throw), right click B (ping), C X (crown), M Y (sound). Lifted from the style-crt-rig mockup.
import { drawText, measure } from './font.js';

const MAP = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right',
  ArrowRight: 'right', Space: 'a', Mouse0: 'a', Mouse2: 'b', KeyC: 'x', KeyM: 'y' };

export const padState = () => ({ up: 0, down: 0, left: 0, right: 0, a: 0, b: 0, x: 0, y: 0 });

// code: a KeyboardEvent.code, or 'Mouse0' / 'Mouse2' for a mouse button; codes off the pad change nothing
export function press(state, code, down) {
  const k = MAP[code];
  if (k) state[k] = down ? 1 : 0;
  return state;
}

// listens on target (window) and returns the live pad state; never prevents default, so typing a name still works
export function bindPad(target, signal) {
  const s = padState(), o = { signal };
  target.addEventListener('keydown', (e) => press(s, e.code, true), o);
  target.addEventListener('keyup', (e) => press(s, e.code, false), o);
  target.addEventListener('mousedown', (e) => press(s, `Mouse${e.button}`, true), o);
  target.addEventListener('mouseup', (e) => press(s, `Mouse${e.button}`, false), o);
  target.addEventListener('blur', () => { for (const k in s) s[k] = 0; }, o);
  return s;
}

const portOf = (cab) => ({ x: Math.round(cab.x + cab.w * 0.68), y: cab.y + cab.h - 6 });

// CSS px boxes for a w x h page: the cabinet fills it, leaving room under its lip for the lower half of the pad
export function tvLayout(w, h) {
  // k: pad units to CSS px, never under 0.8, where 1-px-scale labels outgrow the pad (THROW past its body at 1024x640)
  const k = Math.max(0.8, Math.min(w / 1280, h / 800) * 0.8), m = Math.round(Math.min(w, h) * 0.025);
  const cab = { x: m, y: m, w: w - 2 * m, h: Math.round(h - 2 * m - 66 * k) };
  const lip = Math.max(28, Math.round(cab.h * 0.07)), b = Math.max(16, Math.round(Math.min(w, h) * 0.035));
  const screen = { x: cab.x + b, y: cab.y + b, w: cab.w - 2 * b, h: cab.h - 2 * b - lip };
  return { cab, screen, pad: { x: Math.round(cab.x + cab.w / 2), y: Math.round(cab.y + cab.h - 4 * k), k }, port: portOf(cab) };
}

// the picture tube's outline: rounded corners and edges bowed outward, as a curved CRT is; grow pads it on every side
export function screenPath(g, r, grow = 0) {
  const x = r.x - grow, y = r.y - grow, w = r.w + 2 * grow, h = r.h + 2 * grow, c = Math.min(w, h) * 0.07;
  const bx = w * 0.012, by = h * 0.02;
  g.beginPath();
  g.moveTo(x + c, y);
  g.quadraticCurveTo(x + w / 2, y - by, x + w - c, y);
  g.quadraticCurveTo(x + w, y, x + w, y + c);
  g.quadraticCurveTo(x + w + bx, y + h / 2, x + w, y + h - c);
  g.quadraticCurveTo(x + w, y + h, x + w - c, y + h);
  g.quadraticCurveTo(x + w / 2, y + h + by, x + c, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - c);
  g.quadraticCurveTo(x - bx, y + h / 2, x, y + c);
  g.quadraticCurveTo(x, y, x + c, y);
  g.closePath();
}

const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
// a soft elliptical shadow that fades to nothing at its edge
function blob(g, x, y, rx, ry, a) {
  g.save(); g.translate(x, y); g.scale(rx, ry);
  const f = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  f.addColorStop(0, `rgba(10,18,30,${a})`); f.addColorStop(0.6, `rgba(10,18,30,${a * 0.55})`); f.addColorStop(1, 'rgba(10,18,30,0)');
  g.fillStyle = f; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill();
  g.restore();
}
const rnd = (i, s) => { const v = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453; return v - Math.floor(v); };

// rect: the cabinet; screenRect: the picture inside it (CSS px). now (ms) drives the snowfall; pass 0 to hold it still.
// Frosty white plastic, so the set sits in the snow picture it shows rather than fighting it.
export function drawCabinet(g, rect, screenRect, now = 0) {
  const { x, y, w, h } = rect, sr = screenRect, b = sr.x - x, lipTop = sr.y + sr.h + b * 0.6, rad = Math.min(w, h) * 0.06;
  blob(g, x + w / 2, y + h, w * 0.55, 30, 0.6); // the floor under it
  const body = g.createLinearGradient(0, y, 0, y + h);
  body.addColorStop(0, '#f4f7fa'); body.addColorStop(0.75, '#d6dee6'); body.addColorStop(1, '#b8c4cf');
  g.fillStyle = body; rr(g, x, y, w, h, rad); g.fill();
  g.strokeStyle = '#7d8c9b'; g.lineWidth = 2; g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.8)'; g.beginPath(); g.moveTo(x + rad, y + 3); g.lineTo(x + w - rad, y + 3); g.stroke();
  // the opening follows the tube's curve: a grey bevel, then the black gap round the glass
  g.fillStyle = '#9aa8b5'; screenPath(g, sr, b * 0.5); g.fill();
  g.fillStyle = '#2b333d'; screenPath(g, sr, b * 0.32); g.fill();
  g.fillStyle = '#0c1016'; screenPath(g, sr, b * 0.1); g.fill();
  // the picture: a winter sky, two snow hills and falling snow
  g.save(); screenPath(g, sr); g.clip();
  const sky = g.createLinearGradient(0, sr.y, 0, sr.y + sr.h);
  sky.addColorStop(0, '#4f78a8'); sky.addColorStop(0.55, '#9dbcd8'); sky.addColorStop(1, '#e6eef5');
  g.fillStyle = sky; g.fillRect(sr.x - 20, sr.y - 20, sr.w + 40, sr.h + 40);
  g.fillStyle = '#e2ebf2'; g.beginPath(); g.ellipse(sr.x + sr.w * 0.25, sr.y + sr.h * 1.05, sr.w * 0.45, sr.h * 0.22, 0, 0, 7); g.fill();
  g.fillStyle = '#f4f8fb'; g.beginPath(); g.ellipse(sr.x + sr.w * 0.8, sr.y + sr.h * 1.08, sr.w * 0.5, sr.h * 0.2, 0, 0, 7); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.85)';
  const p = Math.max(2, Math.round(sr.h / 200)); // a flake is one chunky pixel
  for (let i = 0; i < 90; i++) {
    const fy = (rnd(i, 1) * sr.h + now * (0.012 + rnd(i, 2) * 0.02)) % sr.h;
    const fx = (rnd(i, 3) * sr.w + Math.sin(now / 1500 + i) * 6 + sr.w) % sr.w;
    g.fillRect(Math.round(sr.x + fx), Math.round(sr.y + fy), p, p);
  }
  const glare = g.createLinearGradient(sr.x, sr.y, sr.x + sr.w * 0.6, sr.y + sr.h);
  glare.addColorStop(0, 'rgba(255,255,255,0.14)'); glare.addColorStop(0.35, 'rgba(255,255,255,0)');
  g.fillStyle = glare; g.fillRect(sr.x - 20, sr.y - 20, sr.w + 40, sr.h + 40);
  g.restore();
  // the front lip: brand, knobs, power light and the P1 port
  const by = Math.round((lipTop + y + h) / 2), s = Math.max(2, Math.round((y + h - lipTop) / 20));
  drawText(g, 'SNOWTRON', x + rad, by - Math.round(3.5 * s), { scale: s, color: '#7d8c9b', shadow: '#ffffff' });
  drawText(g, 'COLOR TRINITUBE', x + rad + measure('SNOWTRON', s) + 3 * s, by - s, { scale: Math.max(1, s >> 1), color: '#93a1ae' });
  const kr = Math.max(7, s * 4);
  for (const kx of [x + w - rad - kr * 9, x + w - rad - kr * 6]) {
    g.fillStyle = '#9aa8b5'; g.beginPath(); g.arc(kx, by, kr + 3, 0, 7); g.fill();
    g.fillStyle = '#e4eaf0'; g.beginPath(); g.arc(kx, by - 1, kr, 0, 7); g.fill();
    g.strokeStyle = '#66737f'; g.lineWidth = 2; g.beginPath(); g.moveTo(kx, by - kr + 2); g.lineTo(kx, by - 2); g.stroke();
  }
  const led = x + w - rad - kr * 2.5;
  g.fillStyle = 'rgba(80,255,120,0.35)'; g.beginPath(); g.arc(led, by, kr * 0.9, 0, 7); g.fill();
  g.fillStyle = '#4dff7c'; g.beginPath(); g.arc(led, by, kr * 0.4, 0, 7); g.fill();
  const pt = portOf(rect);
  g.fillStyle = '#3a414a'; rr(g, pt.x - 15, pt.y - 12, 30, 12, 3); g.fill();
  drawText(g, 'P1', pt.x, pt.y - 22, { scale: 1, color: '#7d8c9b', align: 'center' });
}

// The pad at (x, y), its centre, scaled by k; state values run 0..1 (ease them for travel). port: where the cable plugs in.
export function drawController(g, x, y, k, s, port = null) {
  const tilt = (s.right - s.left) * 0.045, dip = ((s.down - s.up) * 2 + (s.a + s.b + s.x + s.y) * 1.2) * k;
  blob(g, x + 8 * k, y - 34 * k, 215 * k, 40 * k, 0.42); // contact shadow where it leans on the cabinet
  blob(g, x, y + 70 * k, 245 * k, 18 * k, 0.6); // and on the floor in front
  if (port) {
    const sx = x + (40 + tilt * 30) * k, sy = y - 60 * k, sway = Math.sin(performance.now() / 770) * 4 * k;
    g.strokeStyle = '#2b2f36'; g.lineWidth = Math.max(3, 6 * k); g.lineCap = 'round';
    g.beginPath(); g.moveTo(sx, sy);
    g.bezierCurveTo(sx + 50 * k, sy - 30 * k + sway, port.x - 40 * k, port.y + 50 * k - sway, port.x, port.y);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.15)'; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = '#3a414a'; rr(g, port.x - 9, port.y - 2, 18, 12, 3); g.fill(); // the plug
  }
  const rot = tilt - 0.05, labels = [];
  g.save(); g.translate(x, y + dip); g.rotate(rot); g.scale(k, k);
  g.fillStyle = '#a3adb8'; rr(g, -178, -72, 110, 30, 14); g.fill(); rr(g, 68, -72, 110, 30, 14); g.fill(); // shoulder buttons
  const body = g.createLinearGradient(0, -70, 0, 70);
  body.addColorStop(0, '#eef2f6'); body.addColorStop(1, '#b7c2cd');
  g.fillStyle = body; g.strokeStyle = '#74818f'; g.lineWidth = 2;
  g.beginPath(); g.arc(-118, 0, 66, 0, 7); g.arc(118, 0, 66, 0, 7); g.fill();
  rr(g, -118, -56, 236, 112, 50); g.fill();
  g.beginPath(); g.arc(-118, 0, 66, Math.PI * 0.45, Math.PI * 1.55); g.stroke();
  g.beginPath(); g.arc(118, 0, 66, -Math.PI * 0.55, Math.PI * 0.55); g.stroke();
  g.beginPath(); g.moveTo(-90, -57); g.lineTo(90, -57); g.moveTo(-90, 57); g.lineTo(90, 57); g.stroke();
  // d-pad: the cross rocks toward the pressed arm, which lights
  g.fillStyle = '#d3dae2'; g.beginPath(); g.arc(-118, 0, 46, 0, 7); g.fill();
  g.save(); g.translate(-118 + (s.right - s.left) * 2.5, (s.down - s.up) * 2.5);
  g.fillStyle = 'rgba(0,0,0,0.35)'; rr(g, -14, -38, 28, 80, 4); g.fill(); rr(g, -38, -12, 80, 28, 4); g.fill();
  g.fillStyle = '#2f333a'; rr(g, -14, -40, 28, 80, 4); g.fill(); rr(g, -40, -14, 80, 28, 4); g.fill();
  const arm = (key, ax, ay) => { if (s[key] > 0.02) { g.fillStyle = `rgba(120,200,255,${0.5 * s[key]})`; rr(g, ax, ay, 24, 24, 3); g.fill(); } };
  arm('up', -12, -38); arm('down', -12, 14); arm('left', -38, -12); arm('right', 14, -12);
  g.fillStyle = '#464b53'; g.beginPath(); g.arc(0, 0, 8, 0, 7); g.fill();
  g.restore();
  // select and start
  g.save(); g.translate(0, 8); g.rotate(-0.45);
  g.fillStyle = '#6c7480'; rr(g, -40, -6, 30, 11, 6); g.fill(); rr(g, 8, 10, 30, 11, 6); g.fill(); g.restore();
  labels.push(['SELECT', -44, 30, 'left', 0, '#8a94a0'], ['START', 4, 44, 'left', 0, '#8a94a0'],
    ["SNOW MAN'S LAND", 0, -40, 'center', 0, '#6c7480']);
  // face buttons in a diamond, each with its action
  g.fillStyle = '#d3dae2'; g.beginPath(); g.arc(118, 0, 52, 0, 7); g.fill();
  const btn = (key, bx, by, col, dark, letter) => {
    const p = s[key];
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.arc(bx + 1, by + 3, 16, 0, 7); g.fill();
    g.save(); g.translate(bx, by + p * 2.5); g.scale(1 - p * 0.08, 1 - p * 0.08);
    g.fillStyle = p > 0.5 ? dark : col; g.beginPath(); g.arc(0, 0, 16, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.beginPath(); g.ellipse(-4, -6, 7, 4, -0.5, 0, 7); g.fill();
    drawText(g, letter, 0, -7, { scale: 2, color: '#fff', align: 'center' });
    g.restore();
    if (p > 0.05) { g.strokeStyle = `rgba(255,255,255,${0.6 * p})`; g.lineWidth = 2; g.beginPath(); g.arc(bx, by, 16 + 10 * (1 - p), 0, 7); g.stroke(); }
  };
  btn('x', 118, -30, '#5865d8', '#3a45a8', 'X');
  btn('y', 88, 0, '#2fae6a', '#1e7a49', 'Y');
  btn('a', 148, 0, '#e0453c', '#a52c25', 'A');
  btn('b', 118, 30, '#f0c23a', '#b48a1a', 'B');
  // CROWN over X and PING under B; SOUND and THROW hang off the outer sides of Y and A, clear of B whatever their size
  labels.push(['CROWN', 118, -48, 'center', 1, '#56606b'], ['PING', 118, 48, 'center', 0, '#56606b'],
    ['SOUND', 96, 18, 'right', 0, '#56606b'], ['THROW', 140, 18, 'left', 0, '#56606b']);
  const lit = Object.values(s).some((v) => v > 0.05); // the connected light glows while anything is held
  if (lit) { g.fillStyle = 'rgba(255,80,80,0.35)'; g.beginPath(); g.arc(0, -52, 8, 0, 7); g.fill(); }
  g.fillStyle = lit ? '#ff5252' : '#7a2a2a'; g.beginPath(); g.arc(0, -52, 3.5, 0, 7); g.fill();
  g.restore();
  // words go on unscaled and unrotated, at a whole-number scale on whole pixels, so the 5x7 font stays crisp at any k.
  // Anchors are pad units carried through the pad's transform; up is 1 when the anchor is the text's bottom edge.
  const ts = Math.max(1, Math.floor(k / 0.8)), c = Math.cos(rot), sn = Math.sin(rot);
  for (const [t, lx, ly, align, up, color] of labels) {
    const px = x + k * (lx * c - ly * sn), py = y + dip + k * (lx * sn + ly * c);
    drawText(g, t, Math.round(px), Math.round(py) - up * 7 * ts, { scale: ts, color, align });
  }
}

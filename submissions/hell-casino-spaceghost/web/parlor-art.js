// The final reel indexes, wheel pocket, pips and hands come from the settled round.
import { cardFan } from "./cards.js";
const tau = 2 * Math.PI;
const pockets = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22,
  18, 29, 7, 28, 12, 35, 3, 26,
];
const glyphs = ["", "", "7", "✦", "♛"],
  inks = ["#91631e", "#65455d", "#b3333a", "#35766d", "#9e622b"];
export function parlorArt() {
  const stage = document.getElementById("parlorStage"),
    canvas = stage.querySelector("canvas"),
    hands = document.getElementById("parlorHands");
  const ctx = canvas.getContext("2d"),
    reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let frame,
    kind,
    from = [0, 1, 2],
    settled,
    angle = 0;
  function box(x, y, w, h, r, fill, stroke) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  function label(s, x, y, size, color) {
    ctx.fillStyle = color;
    ctx.font = "bold " + size + "px Georgia";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(s, x, y);
  }
  function background() {
    ctx.clearRect(0, 0, 640, 236);
    const g = ctx.createRadialGradient(320, 90, 12, 320, 95, 375);
    g.addColorStop(0, kind === "slots" ? "#51343c" : "#245951");
    g.addColorStop(1, "#0a2428");
    box(0, 0, 640, 236, 13, g);
    ctx.strokeStyle = "#d8b67c44";
    ctx.lineWidth = 1;
    for (const edge of [7, 12]) {
      ctx.beginPath();
      ctx.roundRect(edge, edge, 640 - 2 * edge, 236 - 2 * edge, 10);
      ctx.stroke();
    }
    for (let x = 20; x < 640; x += 20) {
      ctx.fillStyle = "#f6dcb00e";
      ctx.fillRect(x, 17, 1, 202);
    }
  }
  function reels(progress, rolling) {
    const metal = ctx.createLinearGradient(0, 32, 0, 212);
    for (const [a, col] of [
      [0, "#fae2a3"],
      [0.12, "#987443"],
      [0.46, "#50372b"],
      [0.82, "#bb9150"],
      [1, "#f4d8a3"],
    ])
      metal.addColorStop(a, col);
    box(99, 35, 440, 162, 15, metal, "#422f23");
    box(109, 44, 420, 142, 10, "#221b20");
    for (let i = 0; i < 3; i++) {
      const x = 125 + i * 132,
        t = Math.min(1, progress * (1.25 - i * 0.11));
      const dest = settled?.[i] ?? from[i];
      const travel = ((dest - from[i] + 10) % 5) + 5 * (2 + i);
      const value = rolling ? from[i] + travel * (1 - (1 - t) ** 3) : dest;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, 51, 125, 128, 7);
      ctx.clip();
      ctx.fillStyle = "#f0e5c8";
      ctx.fillRect(x, 51, 125, 128);
      for (let k = Math.floor(value) - 1; k <= Math.floor(value) + 1; k++) {
        const sym = ((k % 5) + 5) % 5,
          y = 116 + (k - value) * 92;
        if (sym === 0) {
          ctx.save();
          ctx.translate(x + 62, y);
          ctx.fillStyle = "#9a6631";
          ctx.beginPath();
          ctx.arc(0, 23, 7, 0, tau);
          ctx.fill();
          const brass = ctx.createLinearGradient(-25, -15, 26, 14);
          brass.addColorStop(0, "#97602b");
          brass.addColorStop(0.38, "#f4d58a");
          brass.addColorStop(1, "#a56b30");
          ctx.fillStyle = brass;
          ctx.beginPath();
          ctx.moveTo(-27, 19);
          ctx.bezierCurveTo(-12, 5, -24, -24, 0, -25);
          ctx.bezierCurveTo(24, -24, 12, 5, 27, 19);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = "#785027";
          ctx.stroke();
          ctx.restore();
        } else if (sym === 1) {
          ctx.fillStyle = "#67425f";
          ctx.beginPath();
          ctx.ellipse(x + 60, y + 5, 20, 24, 0.22, 0, tau);
          ctx.fill();
          ctx.fillStyle = "#bd86a0";
          ctx.beginPath();
          ctx.ellipse(x + 52, y - 1, 3, 10, 0.4, 0, tau);
          ctx.fill();
          ctx.fillStyle = "#4a794e";
          ctx.beginPath();
          ctx.ellipse(x + 71, y - 20, 6, 14, 0.94, 0, tau);
          ctx.fill();
        } else label(glyphs[sym], x + 62, y, 76, inks[sym]);
      }
      const shade = ctx.createLinearGradient(0, 51, 0, 179);
      shade.addColorStop(0, "#412c21b8");
      shade.addColorStop(0.38, "#fff5da00");
      shade.addColorStop(0.6, "#fff5da00");
      shade.addColorStop(1, "#473629b0");
      ctx.fillStyle = shade;
      ctx.fillRect(x, 51, 125, 128);
      ctx.restore();
    }
    ctx.fillStyle = "#ffe1a1";
    for (const x of [90, 550]) {
      ctx.beginPath();
      ctx.moveTo(x, 112);
      ctx.lineTo(x + (x < 100 ? 14 : -14), 120);
      ctx.lineTo(x, 128);
      ctx.fill();
    }
    for (let i = 0; i < 16; i++) {
      ctx.beginPath();
      ctx.arc(123 + i * 26, 201, 2.3, 0, tau);
      ctx.fillStyle = "#f4bc67";
      ctx.fill();
    }
  }
  function wheel(progress) {
    const cx = 235,
      cy = 118,
      r = 98,
      sweep = tau / 37,
      target = settled ? pockets.indexOf(settled[0]) : 0;
    const end = -target * sweep,
      travel = ((((end - angle) % tau) + tau) % tau) + tau * 2;
    const turn = settled ? angle + travel * (1 - (1 - progress) ** 3) : 0;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(turn - Math.PI / 2);
    for (let j = 0; j < 37; j++) {
      const a = j * sweep;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, a - sweep / 2, a + sweep / 2);
      ctx.closePath();
      ctx.fillStyle = j === 0 ? "#318570" : j % 2 ? "#a44442" : "#17282a";
      ctx.strokeStyle = "#daa967";
      ctx.lineWidth = 0.8;
      ctx.fill();
      ctx.stroke();
      ctx.save();
      ctx.rotate(a);
      ctx.rotate(Math.PI / 2);
      label(String(pockets[j]), 0, -81, 10, "#ffebc4");
      ctx.restore();
    }
    for (const [radius, ink] of [
      [100, "#e1b36d"],
      [94, "#875e3c"],
      [68, "#e0ba71"],
      [60, "#a97841"],
    ]) {
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, tau);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    const hub = ctx.createRadialGradient(-8, -10, 1, 0, 0, 58);
    hub.addColorStop(0, "#dfaf66");
    hub.addColorStop(0.38, "#694631");
    hub.addColorStop(1, "#382d27");
    ctx.beginPath();
    ctx.arc(0, 0, 57, 0, tau);
    ctx.fillStyle = hub;
    ctx.fill();
    for (let i = 0; i < 4; i++) {
      ctx.rotate(tau / 4);
      box(-4, 0, 8, 38, 4, "#d9b474");
    }
    ctx.restore();
    if (settled) {
      const a = -Math.PI / 2 - (1 - progress) ** 2 * tau * 3;
      ctx.beginPath();
      ctx.arc(cx + 72 * Math.cos(a), cy + 72 * Math.sin(a), 5, 0, tau);
      ctx.fillStyle = "#fff9dc";
      ctx.fill();
    }
    label("ROULETTE", 443, 77, 20, "#ecce98");
    label(progress === 1 && settled ? String(settled[0]) : "◇", 443, 129, 55, "#fff1cb");
    label("SINGLE ZERO", 443, 174, 12, "#bdab87");
  }
  function die(x, y, n, rot) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    box(-40, -32, 82, 80, 14, "#6b252a", "#d8ad77");
    box(-42, -43, 80, 79, 13, "#f3e0b8", "#c9a072");
    const pts = [
      [0, 0],
      [-21, -21],
      [21, 21],
      [21, -21],
      [-21, 21],
      [-21, 0],
      [21, 0],
    ];
    const ids = [[], [0], [1, 2], [1, 0, 2], [1, 2, 3, 4], [0, 1, 2, 3, 4], [1, 2, 3, 4, 5, 6]][n];
    for (const i of ids) {
      ctx.beginPath();
      ctx.arc(pts[i][0] - 2, pts[i][1] - 4, 5.6, 0, tau);
      ctx.fillStyle = n === 1 ? "#ac373e" : "#393029";
      ctx.fill();
    }
    ctx.restore();
  }
  function dice(t) {
    const values = settled || [3, 4];
    for (let i = 0; i < 2; i++) {
      const p = 1 - t,
        hop = Math.abs(Math.sin(t * Math.PI * 4)) * 37 * p;
      const n = t < 0.96 && settled ? 1 + ((Math.floor(t * 23) + i * 3) % 6) : values[i];
      die(
        248 + i * 144 + Math.sin(t * tau * 2) * 16 * p,
        117 - hop,
        n,
        (i ? -0.19 : 0.13) + p * Math.PI * (i ? -2 : 2),
      );
    }
  }
  function reset(mode) {
    cancelAnimationFrame(frame);
    kind = mode;
    stage.dataset.game = kind;
    settled = null;
    from = [0, 1, 2];
    angle = 0;
    hands.hidden = kind !== "war";
    canvas.hidden = kind === "war";
    if (kind === "war") {
      for (const row of hands.querySelectorAll(".hand")) cardFan(row, [255]);
    } else {
      background();
      if (kind === "slots") reels(1, false);
      else if (kind === "dice") dice(1);
      else wheel(1);
    }
  }
  function reveal(a, b, c) {
    cancelAnimationFrame(frame);
    if (settled) {
      from = settled;
      angle = (-pockets.indexOf(settled[0]) * tau) / 37;
    }
    settled = [a, b, c];
    if (kind === "war") {
      Array.from(hands.querySelectorAll(".hand")).forEach((row, i) => cardFan(row, [settled[i]]));
      return;
    }
    const start = performance.now();
    function draw(now) {
      const t = reduce.matches ? 1 : Math.min(1, (now - start) / 780);
      background();
      if (kind === "roulette") wheel(t);
      else if (kind === "dice") dice(t);
      else reels(t, true);
      if (t < 1) frame = requestAnimationFrame(draw);
    }
    draw(start);
  }
  return { reset, reveal, stop: () => cancelAnimationFrame(frame) };
}

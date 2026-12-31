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
  let request, pieces, progress;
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
    // Petite corner fans picked out in gilt thread.
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      ctx.save();
      ctx.translate(320 + sx * 293, 118 + sy * 91);
      ctx.scale(-sx, -sy);
      ctx.strokeStyle = "#f8d59773";
      ctx.lineWidth = .9;
      ctx.beginPath();
      for (let k = 0; k <= 6; k++) {
        const a = k * Math.PI / 12;
        ctx.moveTo(0, 0);
        ctx.lineTo(21 * Math.cos(a), 21 * Math.sin(a));
      }
      for (const r of [18, 23]) {
        ctx.moveTo(r, 0);
        ctx.arc(0, 0, r, 0, Math.PI / 2);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  function reels(progress, rolling) {
    const reels = from.map((value, i) => {
      const t = Math.min(1, progress * (1.25 - i * 0.11));
      const dest = settled?.[i] ?? value;
      const travel = ((dest - value + 5) % 5) + 5 * (2 + i);
      return rolling ? value + travel * (1 - (1 - t) ** 3) : dest;
    });
    if (pieces) return pieces.draw({ reels });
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
      const x = 125 + i * 132, value = reels[i];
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
    if (pieces) {
      pieces.draw({ turn, ball: settled ? -((1 - progress) ** 2) * tau * 3 : undefined });
    } else sectors(cx, cy, r, sweep, turn, progress);
    if (pieces && lastLabel === (progress === 1 && settled ? settled[0] : null)) return;
    label("ROULETTE", 443, 77, 20, "#ecce98");
    label(progress === 1 && settled ? String(settled[0]) : "◇", 443, 129, 55, "#fff1cb");
    label("SINGLE ZERO", 443, 174, 12, "#bdab87");
  }
  function sectors(cx, cy, r, sweep, turn, progress) {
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
    if (pieces) {
      // Successive flights lose speed on impact. Constant acceleration
      // makes peak height proportional to the square of flight time.
      let hop = 0;
      for (const [start, end] of [[0, .47], [.47, .75], [.75, .91], [.91, 1]]) {
        if (t <= end) {
          hop = 60 * (t - start) * (end - t);
          break;
        }
      }
      for (const side of [-1, 1]) {
        const x = 320 + side * (9.2 + 3.1 * (1 - t) ** 2) * 236 / 26;
        ctx.save();
        ctx.translate(x, 165 - side * 8);
        ctx.scale(1, .43);
        const shade = ctx.createRadialGradient(0, 0, 6, 0, 0, 83);
        shade.addColorStop(0, "rgba(4, 10, 12, " + (.9 - .14 * hop) + ")");
        shade.addColorStop(1, "rgba(6, 10, 11, 0)");
        ctx.fillStyle = shade;
        ctx.fillRect(-83, -83, 166, 166);
        ctx.restore();
      }
      return pieces.draw({ values, before: from, t, hop });
    }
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
  // Static backgrounds and inscriptions need only one paint per turn.
  // Leave the moving 3D parts on their own transparent canvas.
  let lastLabel;
  function drawAt(t) {
    progress = t;
    const classic = kind === "war" && !pieces;
    hands.hidden = !classic;
    canvas.hidden = classic;
    if (classic) return;
    const current = kind === "roulette" && settled && t === 1 ? settled[0] : null;
    if (!pieces || kind === "dice" || lastLabel !== current) {
      background();
      if (kind === "war") {
        label("PASSENGER", 217, 29, 15, "#ffe1a1");
        label("HOUSE", 423, 29, 15, "#ffe1a1");
        label("♧", 320, 124, 35, "#d8b67c88");
      }
    }
    if (kind === "slots") reels(t, !!settled);
    else if (kind === "dice") dice(t);
    else if (kind === "war") pieces.draw({ t, values: settled });
    else wheel(t);
    lastLabel = current;
  }
  function stop() {
    cancelAnimationFrame(frame);
    request?.abort();
    request = pieces = null;
  }
  async function loadPieces(backend, signal) {
    function lost(error) {
      if (signal.aborted) return;
      console.warn("Using flat table art", error.message);
      pieces = null;
      drawAt(progress);
    }
    try {
      const { openPieces } = await import("./lantern/croupier.js");
      if (signal.aborted) return;
      const view = await openPieces(kind, backend, signal, lost);
      if (signal.aborted) return;
      pieces = view;
      stage.append(view.canvas);
      lastLabel = undefined;
      drawAt(progress);
    } catch (error) {
      lost(error);
    }
  }
  function reset(mode) {
    stop();
    kind = mode;
    stage.dataset.game = kind;
    settled = null;
    from = kind === "dice" ? [3, 4] : [0, 1, 2];
    angle = 0;
    if (kind === "war") {
      for (const row of hands.querySelectorAll(".hand")) cardFan(row, [255]);
    }
    const backend = document.getElementById("scene")?.dataset.deckSplats;
    const fine = backend && document.getElementById("splatSetting")?.checked;
    const scale = fine && (kind === "war" || kind === "roulette")
      ? 6 : Math.min(4, Math.max(2, Math.ceil(devicePixelRatio)));
    canvas.width = 640 * scale;
    canvas.height = 236 * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    lastLabel = undefined;
    drawAt(1);
    if (backend) {
      request = new AbortController();
      loadPieces(backend, request.signal);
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
      if (!pieces) {
        progress = 1;
        return;
      }
    }
    const start = performance.now();
    function draw(now) {
      const t = reduce.matches ? 1 : Math.max(0, Math.min(1, (now - start) / 780));
      drawAt(t);
      if (t < 1) frame = requestAnimationFrame(draw);
    }
    draw(start);
  }
  return { reset, reveal, stop };
}

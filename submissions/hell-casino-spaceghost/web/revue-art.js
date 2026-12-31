// All instruments use the same 320 × 108 pixel surface. Pointer hits and
// keyboard cues use the same geometry and clock as the moving pieces.
const brass = "#d5a352",
  ivory = "#fae9c6",
  blue = "#8ec6c1",
  wine = "#8b4251";
function rect(c, x, y, w, h, color) {
  c.fillStyle = color;
  c.fillRect(Math.round(x), Math.round(y), w, h);
}
function line(c, points, color, width = 1) {
  c.beginPath();
  c.moveTo(...points[0]);
  for (const p of points.slice(1)) c.lineTo(...p);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}
function shape(c, points, color) {
  c.beginPath();
  c.moveTo(...points[0]);
  for (const p of points.slice(1)) c.lineTo(...p);
  c.closePath();
  c.fillStyle = color;
  c.fill();
}
function circle(c, x, y, r, color) {
  c.beginPath();
  c.arc(x, y, r, 0, 2 * Math.PI);
  c.fillStyle = color;
  c.fill();
}
function label(c, text, x, y, color = ivory) {
  c.fillStyle = color;
  c.font = "bold 10px Georgia";
  c.textAlign = "center";
  c.fillText(text, x, y);
}
function star(c, x, y, r, color) {
  rect(c, x - r, y, 2 * r + 1, 1, color);
  rect(c, x, y - r, 1, 2 * r + 1, color);
}
export const leverPosition = (time) =>
  (1 - Math.cos((time * Math.PI) / 1350)) / 2;
export const sweetSpot = (progress) => (progress % 2 ? 0.31 : 0.7);
const leverBand = 0.15;
export const leverReady = (time, progress) =>
  Math.abs(leverPosition(time) - sweetSpot(progress)) <= leverBand;
export function firefly(i, time) {
  const t = time / 850 + i * 2.26;
  return {
    x: 54 + i * 103 + Math.sin(t * 1.35) * 28,
    y: 59 - Math.sin(t) * 25,
  };
}
function music(c, s) {
  rect(c, 0, 0, 320, 108, "#211c29");
  const glow = c.createRadialGradient(160, 52, 8, 160, 45, 153);
  glow.addColorStop(0, "#724b40");
  glow.addColorStop(1, "#211723");
  c.fillStyle = glow;
  c.fillRect(0, 0, 320, 74);
  // Velvet gathered at each wing frames the actual Orpheum instrument.
  for (const side of [0, 1]) {
    c.save();
    if (side) {
      c.translate(320, 0);
      c.scale(-1, 1);
    }
    shape(
      c,
      [
        [0, 0],
        [98, 0],
        [61, 19],
        [28, 38],
        [12, 73],
        [0, 73],
      ],
      "#622935",
    );
    for (let i = 0; i < 5; i++) {
      line(
        c,
        [
          [6 + i * 18, 0],
          [7 + i * 9, 18],
          [5 + i * 4, 38],
        ],
        i % 2 ? "#813c43" : "#492233",
        2,
      );
      star(c, 49 + i * 13, 52 + Math.sin(i * 1.7) * 12, (i % 2) + 1, brass);
    }
    line(
      c,
      [
        [0, 40],
        [15, 35],
        [26, 32],
      ],
      brass,
      2,
    );
    c.restore();
  }
  const organ = fixtureImage("music");
  if (organ) {
    const h = 89,
      w = (h * organ.naturalWidth) / organ.naturalHeight;
    c.imageSmoothingEnabled = true;
    c.drawImage(organ, Math.round(160 - w / 2), 2, Math.round(w), h);
    c.imageSmoothingEnabled = false;
  }
  rect(c, 0, 73, 320, 35, "#491f2a");
  rect(c, 0, 73, 320, 2, brass);
  for (let i = 0; i < 3; i++) {
    const x = 27 + i * 91,
      lit = s.light === i;
    rect(c, x, 78, 83, 26, "#130f18");
    rect(c, x + 1, 78, 79, lit ? 19 : 22, lit ? "#e2b359" : ivory);
    rect(c, x + 3, 80, 74, 2, lit ? "#ffefaa" : "#fff9e7");
    label(c, ["LOW", "MIDDLE", "HIGH"][i], x + 39, 94, "#4b302e");
    if (lit)
      for (let j = 0; j < 3; j++)
        star(
          c,
          x + 25 + j * 14,
          17 + Math.sin(s.time / 145 + j) * 5,
          3,
          "#ffe2a0",
        );
  }
}
function garden(c, s) {
  rect(c, 0, 0, 320, 108, "#152f39");
  for (let i = 0; i < 7; i++) {
    line(
      c,
      [
        [i * 50 - 6, 83],
        [i * 50 + 6, 16],
        [160, -23],
      ],
      "#42605c",
      2,
    );
    line(
      c,
      [
        [i * 50 - 3, 83],
        [i * 50 + 9, 16],
      ],
      "#253e45",
    );
  }
  circle(c, 257, 18, 10, "#bfbd9a");
  circle(c, 253, 15, 9, "#233d44");
  for (let i = 0; i < 36; i++) {
    const x = (i * 43) % 323,
      tip = 73 + ((i * 17) % 23);
    shape(
      c,
      [
        [x - 2, 108],
        [x - 5, tip],
        [x + 4, 99],
        [x + 13, tip - 4],
        [x + 4, 108],
      ],
      i % 2 ? "#345747" : "#223c36",
    );
    if (i % 6 === 0) star(c, x, tip, 3, "#ccabb0");
  }
  for (let i = 0; i < 3; i++) {
    if (s.caught & (1 << i)) continue;
    const p = firefly(i, s.time),
      ready = p.y < 63;
    circle(c, p.x, p.y, ready ? 9 : 6, ready ? "#486757" : "#334f48");
    const wing = Math.cos(s.time / 65 + i) > 0 ? 4 : 2;
    rect(c, p.x - wing - 1, p.y - 2, wing, 2, blue);
    rect(c, p.x + 1, p.y - 2, wing, 2, blue);
    star(c, p.x, p.y, ready ? 3 : 1, ready ? "#fff3a4" : brass);
    label(c, String(i + 1), p.x, p.y - 8);
  }
}
function engine(c, s) {
  rect(c, 0, 0, 320, 108, "#27242a");
  for (let x = 0; x < 320; x += 40) {
    rect(c, x, 0, 1, 108, "#51433d");
    for (const y of [5, 97]) circle(c, x + 5, y, 2, "#705a4c");
  }
  const hand = leverPosition(s.time),
    target = sweetSpot(s.progress);
  const angle = (value) => Math.PI * (1.18 + 0.64 * value);
  const dial = (v, r) => [
    160 + Math.cos(angle(v)) * r,
    142 + Math.sin(angle(v)) * r,
  ];
  for (let i = 0; i <= 50; i++) {
    const v = i / 50,
      good = Math.abs(v - target) <= leverBand;
    line(
      c,
      [dial(v, 103), dial(v, good ? 118 : i % 5 === 0 ? 117 : 109)],
      good ? "#a5d9b5" : brass,
      good ? 3 : 1,
    );
  }
  line(c, [[160, 142], dial(hand, 117)], "#f3d29b", 3);
  circle(c, ...dial(hand, 115), 3, "#ffe9ab");
  for (let i = 0; i < 2; i++) {
    circle(c, 43 + i * 234, 52, 14, "#46292c");
    circle(c, 43 + i * 234, 52, 9, i < s.progress ? "#b6e1b2" : "#72514b");
  }
  label(c, "AHEAD", 160, 88, ivory);
  label(c, "STEAM", 160, 102, brass);
}
export const laneX = (i) => 63 + i * 97;
export function riverGate(s) {
  const good = s.sequence[Math.min(s.progress, s.sequence.length - 1)];
  const depth = Math.min(1, (s.time - s.gateStart) / s.gateLength),
    y = 24 + depth * 59;
  return { good, y };
}
function channel(c, s) {
  rect(c, 0, 0, 320, 108, "#26454d");
  rect(c, 0, 0, 320, 18, "#313848");
  circle(c, 232, 12, 7, "#debf96");
  rect(c, 0, 17, 320, 2, "#a28876");
  for (let j = 0; j < 23; j++) {
    const y = 21 + ((j * 17 + s.time / 45) % 86),
      x = ((j * 77) % 350) - 14;
    rect(c, x, y, 8 + (j % 10), 1, j % 3 ? "#416269" : "#729287");
  }
  shape(
    c,
    [
      [0, 17],
      [27, 19],
      [46, 35],
      [25, 59],
      [39, 77],
      [14, 106],
      [0, 108],
    ],
    "#242d2d",
  );
  shape(
    c,
    [
      [320, 18],
      [295, 19],
      [278, 41],
      [302, 57],
      [284, 79],
      [307, 108],
      [320, 108],
    ],
    "#292c31",
  );
  const { good, y } = riverGate(s);
  for (let i = 0; i < 3; i++) {
    const x = laneX(i);
    if (i === good) {
      for (const sign of [-1, 1]) {
        rect(c, x + sign * 21 - 1, y - 7, 3, 9, "#934e4f");
        star(c, x + sign * 21, y - 8, 3, "#ffe19c");
      }
    } else {
      shape(
        c,
        [
          [x - 27, y + 2],
          [x - 14, y - 4],
          [x - 3, y - 2],
          [x + 9, y - 7],
          [x + 29, y + 2],
        ],
        "#ac8d65",
      );
      rect(c, x - 23, y + 2, 46, 2, "#e0c19a");
    }
  }
  const x = laneX(s.lane);
  shape(
    c,
    [
      [x - 8, 102],
      [x - 7, 87],
      [x, 79],
      [x + 7, 87],
      [x + 8, 102],
    ],
    "#c7a06e",
  );
  rect(c, x - 4, 88, 9, 11, wine);
  rect(c, x - 1, 86, 3, 9, ivory);
  label(c, ["PORT", "MID", "STBD"][s.lane], x, 106);
}
function crossing(c, t, afloat) {
  rect(c, 0, 0, 320, 108, "#201d35");
  rect(c, 0, 66, 320, 42, "#304650");
  for (let i = 0; i < 34; i++)
    star(c, (i * 67) % 319, (i * 37) % 55, 1, i % 3 ? blue : brass);
  circle(c, 252, 20, 13, "#e9d3a8");
  circle(c, 248, 16, 11, "#2a263a");
  for (let i = 0; i < 17; i++)
    rect(
      c,
      ((i * 73 + t / 50) % 350) - 24,
      70 + ((i * 11) % 35),
      8 + (i % 16),
      1,
      "#68877c",
    );
  const boat = afloat && ghostPacket();
  if (boat) {
    const x = 39 + Math.sin(t / 9000) * 23;
    const width = 201,
      height = (width * boat.naturalHeight) / boat.naturalWidth;
    c.drawImage(
      boat,
      Math.round(x),
      Math.round(86 - height + Math.sin(t / 720)),
      width,
      Math.round(height),
    );
    for (let i = 0; i < 15; i++)
      rect(
        c,
        x + 9 + i * 12,
        88 + (i % 3),
        4 + (i % 5),
        1,
        i % 2 ? "#8e7553" : "#405955",
      );
  }
}
const images = new Map();
function fixtureImage(name) {
  let img = images.get(name);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.src = new URL("./art/revue/" + name + ".webp", import.meta.url).href;
    images.set(name, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}
export const ghostPacket = () => fixtureImage("belle");

const framesByKind = new Map();
export function instrumentSprite(kind, frame) {
  const img = fixtureImage(kind);
  if (!img) return null;
  if (!framesByKind.has(kind)) framesByKind.set(kind, []);
  const frames = framesByKind.get(kind);
  if (frames[frame]) return frames[frame];
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight + 8;
  const c = canvas.getContext("2d");
  c.drawImage(img, 0, 8);
  const w = canvas.width,
    h = canvas.height;
  const phase = (frame * Math.PI) / 4;
  if (kind === "music") {
    const x = w * (0.28 + frame * 0.06),
      y = 10 + Math.sin(phase) * 5;
    rect(c, x, y, 3, 2, brass);
    rect(c, x + 2, y - 4, 1, 5, ivory);
    rect(c, x + 3, y - 4, 2, 1, ivory);
  } else if (kind === "lights") {
    for (let i = 0; i < 3; i++)
      star(
        c,
        w * (0.3 + i * 0.2) + 5 * Math.sin(phase + i),
        h * 0.6 + 10 * Math.cos(phase + 2 * i),
        2,
        "#fff5a4",
      );
  } else if (kind === "engine") {
    for (let i = 0; i < 3; i++) {
      const rise = (frame + i * 3) % 8;
      circle(
        c,
        w * 0.74 + Math.sin(phase + i) * 2,
        11 - rise,
        0.7 + rise / 7,
        "rgba(230,221,202,.45)",
      );
    }
  } else {
    star(c, w * 0.73 + 3 * Math.sin(phase), h * 0.52, frame < 3 ? 2 : 1, ivory);
  }
  frames[frame] = canvas;
  return canvas;
}
export function drawInstrument(canvas, s, reduceMotion) {
  const c = canvas.getContext("2d");
  c.imageSmoothingEnabled = false;
  if (s.kind === "music") music(c, s);
  else if (s.kind === "lights") garden(c, s);
  else if (s.kind === "engine") engine(c, s);
  else if (s.kind === "river") channel(c, s);
  else crossing(c, reduceMotion ? 1800 : s.time, s.afloat);
  celebrate(c, s, reduceMotion);
}
function celebrate(c, s, reduceMotion) {
  if (s.mode === "won" || s.duetUntil > s.time)
    for (let i = 0; i < 11; i++)
      star(
        c,
        (i * 37 + 12) % 320,
        8 + ((i * 23 + 110 - (reduceMotion ? 0 : s.time / 50)) % 96),
        2,
        "#ffe0a1",
      );
}

// The same logical coordinates serve the moving Gaussians and the
// pointer. Leave the directions legible over lamplight on the brightest key.
export function lettering(canvas, s) {
  const c = canvas.getContext("2d");
  c.setTransform(canvas.width / 320, 0, 0, canvas.height / 108, 0, 0);
  c.clearRect(0, 0, 320, 108);
  c.shadowBlur = 9;
  c.shadowColor = "#0b141e";
  c.shadowOffsetY = 2;
  if (s.kind === "music") {
    c.shadowBlur = c.shadowOffsetY = 0;
    ["LOW", "MIDDLE", "HIGH"].forEach((word, i) =>
      label(c, word, 69 + 91 * i, 92 + (s.light === i ? 2 : 0), "#371d18"),
    );
  } else if (s.kind === "lights") {
    for (let i = 0; i < 3; i++) {
      if (s.caught & (1 << i)) continue;
      const p = firefly(i, s.time);
      circle(c, p.x, p.y - 12, 6, "#0a252fe8");
      label(c, String(i + 1), p.x, p.y - 9, p.y < 63 ? "#f6ffba" : blue);
    }
  } else if (s.kind === "engine") {
    label(c, "AHEAD", 160, 88);
    label(c, "STEAM", 160, 101, brass);
  } else if (s.kind === "river") {
    const x = laneX(s.lane);
    rect(c, x - 18, 98, 36, 10, "#132836ef");
    label(c, ["PORT", "MID", "STBD"][s.lane], x, 106);
  }
  celebrate(c, s, s.still);
}

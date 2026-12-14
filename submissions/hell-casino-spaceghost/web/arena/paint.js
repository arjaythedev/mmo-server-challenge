// Only private round sprites are composited over the two native sector renderers.
import { mobTile } from "./cast-art.js";
import { cast, mobHeight } from "./cast.js";
import { wallDepth, cacheNames } from "./district.js";
import { slabDistance } from "./geometry.js";
import { guns } from "./roster.js";
let sheets;
export function loadCast() {
  if (!sheets)
    sheets = ["freedoom.webp", "packet.webp"].map((name) => {
      const image = new Image();
      image.src = new URL(name, import.meta.url);
      return image;
    });
}
function tile(ctx, sheet, index, x, y, size, mirror = false) {
  const image = sheets[sheet];
  if (!image.complete || !image.naturalWidth) return;
  const cell = sheet ? 256 : 128,
    cols = sheet ? 4 : 8;
  ctx.save();
  ctx.translate(x, y);
  if (mirror) ctx.scale(-1, 1);
  ctx.imageSmoothingEnabled = !!sheet;
  ctx.drawImage(
    image,
    (index % cols) * cell,
    Math.floor(index / cols) * cell,
    cell,
    cell,
    -size / 2,
    -size,
    size,
    size,
  );
  ctx.restore();
}
const drownedNames = ["Bilge revenant","Drowned runner","Lantern wight","Quay watchman","Drowned marshal","Silt wraith"];
const tones = {
  ice: "#96ecff",
  expand: "#ffad58",
  shrink: "#b2ff76",
  nova: "#a9ff7c",
  plasma: "#91dfff",
  mine: "#ebb2ff",
  orb: "#98cfff",
};
const tint = (gun) => tones[guns[gun][1]] || "#ffd693";
function spark(c, x, y, r, color) {
  if (r <= 0) return;
  const glow = c.createRadialGradient(x, y, 0, x, y, r);
  glow.addColorStop(0, "#fff6d5");
  glow.addColorStop(0.17, color);
  glow.addColorStop(0.43, color + "9c");
  glow.addColorStop(1, color + "00");
  c.fillStyle = glow;
  c.fillRect(x - r, y - r, r * 2, r * 2);
}
export function ringPainter(canvas, preview = false) {
  const c = canvas.getContext("2d");
  const targetLabel = document.getElementById("ringTarget");
  let vignette;
  const depths = new Float32Array(640);
  function scene(p, now, glass, quiet, drawPortal) {
    loadCast();
    c.clearRect(0, 0, 640, 400);
    const aimingAtExit = drawPortal?.(c, p, now);
    const sn = Math.sin(p.yaw),
      cs = Math.cos(p.yaw),
      eye = p.flags & 2 ? 20 : p.flags & 4 ? 49 : 41,
      horizon = 200 + p.horizon;
    function project(x, y, z) {
      const dx = x - p.x,
        dy = y - p.y,
        depth = sn * dx + cs * dy;
      if (depth < 2) return null;
      return {
        x: 320 + (320 * (cs * dx - sn * dy)) / depth,
        y: horizon + (320 * (eye - z)) / depth,
        depth,
      };
    }
    function line(a, b, col, width = 1) {
      const pa = project(...a),
        pb = project(...b);
      if (!pa || !pb) return;
      c.strokeStyle = col;
      c.lineWidth = width;
      c.beginPath();
      c.moveTo(pa.x, pa.y);
      c.lineTo(pb.x, pb.y);
      c.stroke();
    }
    const moon = p.site === 1,
      bright = moon ? "#b0f4e7" : "#ffd897",
      dark = moon ? "#29546a" : "#733d36";
    // Draw just the missing geometry on machines without a splat renderer.
    if (!glass && !p.layout) {
      for (const z of [-106, 106])
        for (const h of [2, 11, 19]) line([-146, z, h], [146, z, h], bright, h === 11 ? 2 : 1);
      for (const x of [-146, 146])
        for (const h of [2, 11, 19]) line([x, -106, h], [x, 106, h], bright, h === 11 ? 2 : 1);
      for (const x of [-78, 78]) {
        const corners = [
          [x - 12, -15],
          [x + 12, -15],
          [x + 12, 15],
          [x - 12, 15],
        ];
        for (let i = 0; i < 4; i++) {
          const a = corners[i],
            b = corners[(i + 1) % 4];
          if ((b[0] - a[0]) * (p.y - a[1]) - (b[1] - a[1]) * (p.x - a[0]) >= 0) continue;
          const pts = [project(...a, 64), project(...b, 64), project(...b, 0), project(...a, 0)];
          if (pts.some((pt) => !pt)) continue;
          c.fillStyle = i % 2 ? dark : moon ? "#466a7b" : "#925e43";
          c.beginPath();
          for (const pt of pts) c.lineTo(pt.x, pt.y);
          c.closePath();
          c.fill();
          for (const h of [5, 26, 29, 54, 62]) line([...a, h], [...b, h], bright, 1.8);
        }
      }
    }
    const obstruction=(dx,dy)=>p.layout ? wallDepth(p.layout,p.x,p.y,dx,dy) :
      Math.min(slabDistance(p.x,p.y,dx,dy,-78),slabDistance(p.x,p.y,dx,dy,78));
    depths.fill(-1);
    function behindCover(pt, width, paint) {
      // Restrict billboards to unobstructed columns even when only one shoulder is visible.
      c.save();
      c.beginPath();
      const lo = Math.max(0, Math.floor(pt.x - width / 2)),
        hi = Math.min(640, Math.ceil(pt.x + width / 2));
      let start = lo;
      for (let u = lo; u <= hi; u++) {
        if (u < hi && depths[u] < 0) {
          const slope = (u + 0.5 - 320) / 320,
            dx = sn + cs * slope,
            dy = cs - sn * slope;
          depths[u] = obstruction(dx,dy);
        }
        const blocked = u === hi || depths[u] < pt.depth;
        if (blocked) {
          if (u > start) c.rect(start, 0, u - start, 400);
          start = u + 1;
        }
      }
      c.clip();
      paint();
      c.restore();
    }
    if (p.layout && !preview) {
      const stakes = p.layout.CACHE.flatMap(([x,y],i)=>p.caches & (1<<i) ? [[x,y,p.site===3 ? "Medicine" : p.site===4 ? "Watch lamp" : cacheNames[i],"#ffc56c"]] : []);
      if (p.site===2) stakes.push([0,0,"Extraction lift","#8af2d9"]);
      if (p.drop) stakes.push([p.dropX,p.dropY,"Dropped freight","#ffdb78"]);
      for (const [x,y,label,tone] of stakes) {
        const pt=project(x,y,34);
        if (!pt || pt.depth>660 || pt.x<0 || pt.x>640 ||
            wallDepth(p.layout,p.x,p.y,x-p.x,y-p.y)<=1) continue;
        const size=Math.max(4,Math.min(18,1500/pt.depth));
        c.fillStyle=tone; c.beginPath(); c.moveTo(pt.x,pt.y-size); c.lineTo(pt.x+size*.66,pt.y);
        c.lineTo(pt.x,pt.y+size); c.lineTo(pt.x-size*.66,pt.y); c.fill();
        if (pt.depth<360) {
          c.font="bold 12px Georgia"; c.textAlign="center"; const w=c.measureText(label).width+12;
          c.fillStyle="#101f22e6"; c.fillRect(pt.x-w/2,pt.y-size-20,w,16);
          c.fillStyle=tone; c.fillText(label,pt.x,pt.y-size-8); c.textAlign="start";
        }
      }
    }
    const rival = !p.mobs && p.hasRival!==false && project(p.ex, p.ey, 0);
    if (rival && rival.x > -320 && rival.x < 960) {
      const short = !!(p.rivalFlags & 2),
        size = Math.min(850, ((short ? 25 : p.rivalFlags & 4 ? 67 : 54) * 320) / rival.depth);
      const angle = Math.atan2(p.x - p.ex, p.y - p.ey) - p.enemyYaw;
      const rotation = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
      const firing = now - p.rivalFired < 150,
        stride = !quiet && p.moving ? Math.floor(now / 120) % 4 : 0;
      const lift = p.rivalSkin && !quiet && p.moving ? Math.sin(now / 78) * size * 0.02 : 0;
      behindCover(rival, size, () => {
        c.fillStyle = "#15211b83";
        c.beginPath();
        c.ellipse(rival.x, rival.y, size * 0.29, Math.max(1, size * 0.065), 0, 0, 2 * Math.PI);
        c.fill();
        if (p.rivalFlags & 1) spark(c, rival.x, rival.y - size * 0.48, size * 0.62, "#84dcff");
        if (p.rivalSkin) tile(c, 1, 11, rival.x, rival.y + lift, size, rotation >= 5);
        else
          tile(
            c,
            0,
            18 + (firing ? 4 : stride) * 5 + Math.min(rotation, 8 - rotation),
            rival.x,
            rival.y,
            size,
            rotation >= 5,
          );
        if (firing)
          spark(c, rival.x + size * 0.09, rival.y - size * 0.54, size * 0.17, tint(p.rivalGun));
      });
    }
    function drawShot(shot, pt) {
      const radius = Math.max(4, Math.min(65, (shot.owner ? 1850 : 2300) / pt.depth));
      behindCover(pt, radius * 2, () => spark(c, pt.x, pt.y, radius, shot.color || tint(shot.gun)));
    }
    let targetName = aimingAtExit ? "Promenade" : "";
    if (p.mobs) {
      const actors = [];
      for (const m of p.mobs) {
        const pt = project(m.x, m.y, 0);
        if (pt && pt.x > -550 && pt.x < 1190) actors.push({ pt, m });
      }
      for (const shot of p.projectiles) {
        if (shot.gun<0) continue;
        const pt = project(shot.x, shot.y, shot.z);
        if (pt) actors.push({ pt, shot });
      }
      actors.sort((a, b) => b.pt.depth - a.pt.depth);
      for (const { pt, m, shot } of actors) {
        if (shot) {
          drawShot(shot, pt);
          continue;
        }
        const actor = cast[m.kind],
          scale = 320 / pt.depth;
        const size = Math.min(850, mobHeight(m) * scale);
        const bob = actor.float && !quiet ? 1.8 * Math.sin(now * 0.004 + m.id) : 0;
        const foot = pt.y - ((actor.float || 0) + bob) * scale;
        if (
          m.hp &&
          Math.abs(pt.x - 320) < size * 0.27 &&
          foot >= 200 &&
          foot - size <= 200 &&
          obstruction(sn,cs) >= pt.depth
        )
          targetName = p.site===3 ? drownedNames[m.kind] : actor.name;
        const frame = m.hurt ? 3 : m.tell ? 2 : !quiet && Math.floor(m.stride / 10) % 2 ? 1 : 0;
        behindCover(pt, size, () => {
          c.fillStyle = "#0b121999";
          c.beginPath();
          c.ellipse(pt.x, pt.y, size * 0.28, Math.max(1, size * 0.05), 0, 0, Math.PI * 2);
          c.fill();
          if (m.chilled) spark(c, pt.x, foot - size * 0.45, size * 0.47, "#9bdfff");
          if (!m.hp) c.globalAlpha = Math.min(1, m.hurt / 5);
          mobTile(c, m.kind, frame, pt.x, foot, size, p.site===3);
          if (m.tell)
            spark(
              c,
              pt.x,
              foot - size * 0.49,
              size * (quiet ? 0.07 : 0.08 + 0.07 * (1 - m.tell / actor.tell)),
              actor.color,
            );
        });
      }
    } else
      for (const shot of p.projectiles) {
        if (shot.gun < 0) continue;
        const pt = project(shot.x, shot.y, shot.z);
        if (pt) drawShot(shot, pt);
      }
    if (preview) return;
    if (targetLabel.textContent !== targetName) {
      targetLabel.textContent = targetName;
      targetLabel.hidden = !targetName;
    }
    if (!vignette) {
      vignette = c.createRadialGradient(320, 188, 115, 320, 195, 390);
      vignette.addColorStop(0, "#071c1b00");
      vignette.addColorStop(0.72, "#0a192000");
      vignette.addColorStop(1, "#07151ecc");
    }
    c.fillStyle = vignette;
    c.fillRect(0, 0, 640, 400);
    const recoil = Math.max(0, 1 - (now - p.fired) / 164),
      walking = !quiet && p.walking;
    const x = 320 + (walking ? Math.sin(now / 102) * 3 : 0),
      y = 402 + (quiet ? 0 : recoil * 11) + (walking ? Math.sin(now / 52) * 1.8 : 0);
    const size = p.gun < 9 ? 157 : 161;
    const melee = ["contact", "mine", "orb"].includes(guns[p.gun][1]);
    if (recoil > 0.38 && !melee) spark(c, x, y - size * 0.82, quiet ? 10 : 45 * recoil, tint(p.gun));
    if (p.gun < 9) tile(c, 0, 2 * p.gun + (recoil > 0.52 ? 1 : 0), x, y, size);
    else tile(c, 1, p.gun - 9, x, y, size);
    const spread = quiet ? 4 : 4 + 6 * recoil;
    c.lineWidth = 1.5;
    c.strokeStyle = "#171d20";
    c.shadowColor = "#07111a";
    c.shadowBlur = 2;
    c.beginPath();
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ]) {
      c.moveTo(320 + dx * spread, 200 + dy * spread);
      c.lineTo(320 + dx * (spread + 4), 200 + dy * (spread + 4));
    }
    c.strokeStyle = "#ffedbd";
    c.stroke();
    c.shadowBlur = 0;
    c.fillStyle = "#fff7dc";
    c.fillRect(319.4, 199.4, 1.2, 1.2);
    if (now - p.struck < 180) {
      c.strokeStyle = "#dc856b";
      c.lineWidth = quiet ? 2 : 4;
      c.strokeRect(1, 1, 638, 398);
    }
  }
  return scene;
}

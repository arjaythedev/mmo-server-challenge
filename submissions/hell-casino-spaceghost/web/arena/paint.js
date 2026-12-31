// Only private round sprites are composited over the two native sector renderers.
import { mobTile, mobReflection, plate } from "./cast-art.js";
import { ringMirror } from "./reflection.js";
import { drawTile, exposure } from "./relight.js";
import { cast, mobHeight } from "./cast.js";
import { wallDepth, cacheNames } from "./district.js";
import { slabDistance } from "./geometry.js";
import { guns } from "./roster.js";
import { shadowAxis } from "../lantern/bounce.js";
import { bodyShadow, contact, footprint } from "../lantern/contact.js";
import { bolt, glow, spark } from "./light.js";
let sheets;
export function loadCast() {
  if (!sheets)
    sheets = ["freedoom.webp", "packet.webp"].map((name) => {
      const image = new Image();
      image.src = new URL(name, import.meta.url);
      return image;
    });
}
// Start decoding while the card is open. Neither these requests nor the
// background scene can gate a round. Both solo drills and the quays
// draw the boarding crew, even inside a ring that also hosts duels.
export function warmCast(withMobs) {
  plate("packet");
  plate("salvage");
  if (withMobs) {
    plate("mobs");
    plate("floor-mobs");
  } else {
    plate("marshal");
    plate("diver");
    plate("floor-marshal");
    plate("floor-diver");
  }
}
function tile(ctx, sheet, index, x, y, size, mirror, levels, detail) {
  if (detail) {
    stamp(ctx, detail, 512, sheet ? 4 : 6, index, x, y, size, mirror, levels, true);
    return;
  }
  const image = sheets[sheet];
  if (!image.complete || !image.naturalWidth) return;
  stamp(ctx, image, sheet ? 256 : 128, sheet ? 4 : 8, index, x, y, size, mirror, levels, !!sheet);
}

function stamp(ctx, image, cell, cols, index, x, y, size, mirror, levels, smooth) {
  ctx.save();
  ctx.translate(x, y);
  if (mirror) ctx.scale(-1, 1);
  ctx.imageSmoothingEnabled = smooth;
  drawTile(ctx, image, index % cols, Math.floor(index / cols), cell, -size/2, -size, size, levels);
  ctx.restore();
}

// Both turnarounds look right. Freedoom's PLAY2..4 face left and the
// original sheet uses the first walking frame as its resting stance.
export function rivalPose(p, now, quiet, nativeMarine = false) {
  const angle = Math.atan2(p.x - p.ex, p.y - p.ey) - p.enemyYaw;
  const rotation = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
  const side = Math.min(rotation, 8 - rotation);
  const firing = now - p.rivalFired < 150;
  const walking = !quiet && p.moving;
  const stride = walking ? Math.floor(now / 120) % 4 : 0;
  const row = firing ? 5 : walking ? 1 + stride : 0;
  const mirror = nativeMarine && side !== 0 && side !== 4 ? rotation < 5 : rotation >= 5;
  const pose = nativeMarine ? Math.max(0, row - 1) : row;
  return { side, firing, mirror, index: pose*5 + side };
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
// Height of the diver's sight above the bottom of each raised pose.
const raised = [0, 0, .92, .77, .79, .74, .82, .79, .63];
const tint = (gun) => tones[guns[gun][1]] || "#ffd693";
export function ringPainter(canvas, preview = false) {
  const c = canvas.getContext("2d");
  const targetLabel = document.getElementById("ringTarget");
  let vignette;
  let depths = new Float32Array(640), savedFloor;
  function scene(p, now, glass, quiet, drawPortal, light, pixels = 640, deck = null, floorMap = null) {
    loadCast();
    // Keep the engine's coordinates for all poses and rays. On a glazed
    // view the actor layer can resolve the full width of the display.
    const width = glass ? Math.min(4096, Math.max(640, Math.ceil(pixels/16)*16)) : 640;
    const scale = width/640;
    if (canvas.width !== width) {
      canvas.width = width;
      canvas.height = width*5/8;
      depths = new Float32Array(width);
      vignette = null;
    }
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.imageSmoothingQuality = glass ? "high" : "low";
    c.clearRect(0, 0, 640, 400);
    // Quay lifts, steps and water affect the feet and the eye together.
    // A projected effect at a solid pier still belongs at deck level.
    function ground(x,y) {
      if (!deck) return 0;
      const u = Math.round(p.ring.x+x)/deck.units, v = Math.round(p.ring.y+y)/deck.units;
      const floor = deck.sectorAt(u,-v).floorHeight;
      return floor <= 24 ? floor : 0;
    }
    // Looking back at the promenade can redraw Doom's surface mask.
    // Preserve this quay's columns in the painter's reusable buffer.
    if (floorMap && drawPortal) {
      savedFloor ??= { columns:new Uint8Array(640*400), planes:new Uint8Array(1024) };
      savedFloor.columns.set(floorMap.columns);
      savedFloor.planes.set(floorMap.planes);
      floorMap = savedFloor;
    }
    const aimingAtExit = drawPortal?.(c, p, now);
    const sn = Math.sin(p.yaw),
      cs = Math.cos(p.yaw),
      eye = ground(p.x,p.y) + (p.flags & 2 ? 20 : p.flags & 4 ? 49 : 41),
      horizon = 200 + p.horizon;
    const reflect = glass && ringMirror(c,p,eye,floorMap);
    function project(x, y, z) {
      const dx = x - p.x,
        dy = y - p.y,
        depth = sn * dx + cs * dy;
      if (depth < 2) return null;
      const floor = ground(x,y);
      return {
        floor,
        x: 320 + (320 * (cs * dx - sn * dy)) / depth,
        y: horizon + (320 * (eye - floor - z)) / depth,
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
      const lo = Math.max(0, Math.floor((pt.x - width / 2)*scale)),
        hi = Math.min(depths.length, Math.ceil((pt.x + width / 2)*scale));
      let start = lo;
      for (let u = lo; u <= hi; u++) {
        if (u < hi && depths[u] < 0) {
          const slope = (u + 0.5) / (320*scale) - 1,
            dx = sn + cs * slope,
            dy = cs - sn * slope;
          depths[u] = obstruction(dx,dy);
        }
        const blocked = u === hi || depths[u] < pt.depth;
        if (blocked) {
          if (u > start) c.rect(start/scale, 0, (u-start)/scale, 400);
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
      const actor = glass && plate(p.rivalSkin ? "marshal" : "diver");
      const { side, firing, mirror, index } = rivalPose(p, now, quiet, !actor && !p.rivalSkin);
      behindCover(rival, size, () => {
        const levels = exposure(light, p.ex, p.ey, rival.floor+(short ? 13 : 27), p.yaw, firing && !quiet ? .32 : 0);
        if (actor) reflect(rival, rival.y, size, levels,
          plate(p.rivalSkin ? "floor-marshal" : "floor-diver"), index, mirror);
        if (glass && light) bodyShadow(c, rival, horizon, sn, cs,
          shadowAxis(light, p.ex, p.ey, rival.floor, short ? 25 : 54), short ? 5.5 : 8);
        contact(c, rival.x, rival.y, rival.depth, horizon, short ? 6 : 8.5);
        if (p.rivalFlags & 1) spark(c, rival.x, rival.y - size * 0.48, size * 0.62, "#84dcff");
        if (actor) {
          stamp(c, actor, 512, 5, index, rival.x, rival.y, size, mirror, levels, true);
        } else {
          const portrait = glass && p.rivalSkin && plate("packet");
          tile(c, p.rivalSkin ? 1 : 0, p.rivalSkin ? 11 : 18+index, rival.x, rival.y, size, mirror, levels, portrait);
        }
        if (firing && (!actor || side < (p.rivalSkin ? 3 : 4))) {
          // Muzzles in the final row, relative to the torso in each view.
          const offset = !actor ? .09 : p.rivalSkin ? [0, .17, .29][side] : [0, .25, .34, .31][side];
          spark(c, rival.x + size * (mirror ? -offset : offset),
            rival.y - size * (actor ? .78 : .54), size * .17, tint(p.rivalGun));
        }
      });
    }
    function drawShot(shot, pt) {
      const axes = bolt(pt, shot, horizon, sn, cs, quiet);
      const color = shot.color || tint(shot.gun);
      // Apply the pool of light behind sprites, inside the same visible
      // columns as the projectile. The floor has its own foreshortening.
      const foot = horizon + 320 * (eye - pt.floor) / pt.depth;
      const pool = !quiet && foot < 464 && footprint(pt.x, foot, pt.depth,
        horizon, 5 + Math.abs(shot.z) * .36);
      const width = 6 * Math.max(axes.a, pool?.a || 0);
      if (pt.x + width/2 < 0 || pt.x - width/2 > 640) return;
      behindCover(pt, width, () => {
        if (pool) {
          c.globalCompositeOperation = "destination-over";
          glow(c, pt.x, foot, pool, color, .35 / (1 + (shot.z/34)**2));
          c.globalCompositeOperation = "source-over";
        }
        glow(c, pt.x, pt.y, axes, color);
      });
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
          const shade = m.hp ? 1 : Math.min(1, m.hurt / 5);
          const mid = pt.floor + (actor.float || 0) + mobHeight(m) / 2;
          const levels = exposure(light, m.x, m.y, mid, p.yaw);
          if (reflect) reflect(pt, foot, size, levels, mobReflection(m.kind, p.site===3),
            4*m.kind + frame, false, true, shade);
          if (glass && light) bodyShadow(c, pt, horizon, sn, cs,
            shadowAxis(light, m.x, m.y, pt.floor+(actor.float || 0), mobHeight(m)), mobHeight(m)*.15,
            shade * (actor.float ? .55 : 1));
          contact(c, pt.x, pt.y, pt.depth, horizon, mobHeight(m) * 0.15,
            shade * (actor.float ? 0.55 : 1));
          if (m.chilled) spark(c, pt.x, foot - size * 0.45, size * 0.47, "#9bdfff");
          if (!m.hp) c.globalAlpha = shade;
          mobTile(c, m.kind, frame, pt.x, foot, size, p.site===3, levels, glass);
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
    const diver = p.gun < 9;
    const size = diver ? 157 : 161;
    const detail = glass && plate(diver ? "salvage" : "packet");
    const action = recoil > .52;
    const melee = ["contact", "mine", "orb"].includes(guns[p.gun][1]);
    if (recoil > .38 && !melee) {
      let sight = .82;
      if (diver && detail) {
        sight = action ? raised[p.gun] : .92;
        if (!action && p.gun === 8) sight = .74;
      }
      spark(c, x, y - size * sight, quiet ? 10 : 45 * recoil, tint(p.gun));
    }
    const weapon = exposure(light, p.x, p.y, eye - 10, p.yaw, quiet || melee ? 0 : .6 * recoil**2);
    const index = diver ? 2 * p.gun + Number(action) : p.gun - 9;
    tile(c, diver ? 0 : 1, index, x, y, size, false, weapon, detail);
    const spread = quiet ? 4 : 4 + 6 * recoil;
    c.lineWidth = 1.5;
    c.strokeStyle = "#171d20";
    c.shadowColor = "#07111a";
    c.shadowBlur = 2*scale;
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

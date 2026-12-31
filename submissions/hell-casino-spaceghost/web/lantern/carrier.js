import { fromMap, salonCenter, toMap } from "../coordinates.js";

// Mount the carrier beside the stop so the sign is visible from the
// floor. Choose the same track for everyone, independent of camera pose.
export function carrier(deck, tables, cart) {
  // The thirteen raised stops form a checkerboard. Test cell centres
  // against the square outer stops and the five round inner stops.
  const col = Math.round((cart.x - 750) / 2125);
  const row = Math.round((cart.y - 750) / 2125);
  if (col < 0 || col > 4 || row < 0 || row > 4 || (col + row) % 2) return;
  const cx = 750 + 2125 * col, cy = 750 + 2125 * row;
  function platform(p) {
    const u = Math.floor((p.x - cx) / 25) + .5;
    const v = Math.floor((p.y - cy) / 25) + .5;
    if (col === 0 || col === 4 || row === 0 || row === 4) return Math.max(Math.abs(u), Math.abs(v)) < 2;
    return u*u + v*v <= 9;
  }
  if (!platform(cart)) return;

  const cell = salonCenter(cart);
  const stop = toMap(cart, cell, false);
  const here = deck.nav.onDeck(stop.x, stop.y);
  // A stop can coincide with one of the three walk-in pavilions.
  // Those rooms have their own local coordinate systems.
  for (const t of tables) {
    if (Math.abs(here.x-t.x) < t.width && here.y > t.south && here.y < t.north) {
      // Leave the dealer's sightline open at the north end.
      const south = here.y > t.y;
      const x = south ? 0 : here.x > t.x ? -90 : 90;
      return { x, y: south ? -175 : 168, h: 0, yaw: 0, room: t.key };
    }
  }

  function clearance(x, y, width, depth) {
    for (const t of tables) {
      if (Math.abs(x-t.x) < t.width + width &&
          y > t.south-depth && y < t.north+depth) return;
    }
    // Sample the footprint in the native BSP. Both stands need
    // level ground and the pulleys must clear the lowest ceiling.
    let h;
    const nx = Math.ceil(width/15), ny = Math.ceil(depth/15);
    for (let i = -nx; i <= nx; ++i) {
      for (let j = -ny; j <= ny; ++j) {
        const dx = i*width/nx, dy = j*depth/ny;
        if (!deck.nav.canWalk(x+dx,y+dy,0)) return;
        const s = deck.sectorAt((x+dx)/deck.units, -(y+dy)/deck.units);
        h ??= s.floorHeight;
        if (s.floorHeight !== h || s.ceilingHeight < h+128) return;
      }
    }
    return h;
  }

  // A stop against the rail can project onto an aisle outside the
  // platform. If no stand fits on the platform in view of that aisle,
  // set it beside the passenger on the same deck. Never move the stop.
  return findStand(true) ?? findStand(false);
  function findStand(onPlatform) {
    let fallback;
    // Prefer a broadside view down an unobstructed aisle. On a narrow
    // landing we can still put the carriage lengthwise along the aisle.
    // One final five-unit stride can cover 156 map units on the outer deck.
    // Leave space above the sign for passengers arriving from either side.
    for (const d of [288, 240, 336, 200, 160, 128, 400, 480, 112, 96, 192, 368, 440, 528, 576, 632, 688, 752, 832, 912]) {
      for (let i = 0; i < 128; ++i) {
        const yaw = Math.PI*(i%4 * 32 + Math.floor(i/4))/64;
        const x = here.x + d*Math.sin(yaw), y = here.y + d*Math.cos(yaw);
        const p = fromMap({x,y},cell,false);
        if (onPlatform ? !platform(p) :
            Math.max(Math.abs(p.x-cell.x), Math.abs(p.y-cell.y)) >= 200) continue;
        if (!deck.nav.visible(here, {x,y}, false)) continue;
        const along = Math.abs(Math.sin(yaw)) > .7;
        for (const north of [along,!along]) {
          const h = clearance(x,y,north ? 24 : 73, north ? 73 : 24);
          if (h === undefined) continue;
          const spot = {x, y, h, yaw: north ? Math.PI/2 : 0};
          if (north === along) return spot;
          fallback ??= spot;
        }
      }
    }
    return fallback;
  }
}

// Match the 64 by 64 shadow tiles in footlights.py. This rack moves,
// so build its five tiles only when it actually arrives in view. The
// two hurricane lamps and three downlights share the usual floor BRDF.
// Spread the rays over frames while the cloud is downloading. If the
// ship changes rooms, dropping this iterator also drops the partial work.
export function* cartLights(deck, stop) {
  let startTime = performance.now();
  const data = new Uint8Array(5*64*65*4);
  const rx = stop.room === "winter-garden" ? 91 : 148;
  const ry = stop.room === "winter-garden" ? 61 : 81;

  for (let i = 0; i < 5; ++i) {
    const lamp = i === 0 || i === 4;
    const offset = lamp ? (i-2)*25.5 : (i-2)*25;
    const x = stop.x + offset*Math.cos(stop.yaw), y = stop.y + offset*Math.sin(stop.yaw);
    const h = stop.h + (lamp ? 86 : 72), reach = lamp ? 350 : 305;
    const start = i*64*4, source = {x, y};
    const colour = lamp ? [62,34,16,0] : [34,24,12,0];
    for (const [k,v] of [x,y,h,reach].entries()) {
      const p = Math.round(4*v) + (k === 3 ? 0 : 32768);
      data[start+4*k] = p;
      data[start+4*k+1] = p >> 8;
      data[start+4*k+2] = colour[k];
    }
    const step = reach/32;
    for (let row=0; row<64; ++row) {
      if (performance.now() - startTime >= .75) {
        yield;
        startTime = performance.now();
      }
      for (let col=0; col<64; ++col) {
        const dx = (col-31.5)*step, dy = (row-31.5)*step;
        const p = start + 4*((row+1)*320+col);
        data[p+1] = 128+stop.h;
        if (dx*dx+dy*dy >= reach*reach) continue;
        if (stop.room) {
          // Only the part of the ray below the rail can hit the table.
          const u = (x+dx)/rx, v = (y+dy)/ry, a = dx/rx, b = dy/ry;
          const t = Math.max(0, Math.min(26.4/h, (a*u+b*v)/(a*a+b*b)));
          if ((u-t*a)**2 + (v-t*b)**2 < 1) continue;
        } else if (!deck.nav.visible(source, {x:x+dx,y:y+dy}, false)) continue;
        data[p] = 255;
      }
    }
  }
  return {atlas: data, stop};
}

// The packet is moored along the sloping bank in channel.py. A long
// surge along the moorings and two small swells lift and pitch the hull.
// The moving SPZ and the water shader both use this clock and this pose.
// Same order as PLANES in nightboat.py, paddle box first.
export const planes = [-91,15,78,181];
export const slope = .064;
export const along = 1 / Math.hypot(1, slope);

export function tide(seconds, heading, capture, software) {
  if (seconds == null || Math.cos(heading) <= -.24) return 0;
  if (capture) return seconds;
  return software ? 0 : Math.floor(seconds*30)/30;
}

export function swell(t) {
  return {
    surge: 18*Math.sin(.37*t) + 3*Math.sin(.86*t),
    heave: 1.8*Math.sin(1.23*t) + .55*Math.sin(1.85*t),
    pitch: .0023*Math.sin(.93*t) - .0007*Math.sin(1.34*t),
  };
}

export function floatHull(mesh, seconds) {
  const { surge, heave, pitch } = swell(seconds);
  // Rotate around the waterline normal to the broadside. In renderer
  // coordinates north is -Z. The origin lies 136 units above the river.
  const s = Math.sin(.5*pitch)*along;
  mesh.quaternion.set(s*slope, 0, s, Math.cos(.5*pitch));
  const p = mesh.position.set(-55,136,1816).applyQuaternion(mesh.quaternion);
  p.set(p.x+55+surge, p.y-136+heave, p.z-1816-slope*surge).multiplyScalar(1/64);
}

// A model of the same packet lies beyond the south edge of each table.
// Turn the ship and its moorings together, about the waterline.
export const modelScale = .23;
export const stern = { x:-32, y:-32, h:12 };

export function modelBoat(mesh, seconds) {
  floatHull(mesh, seconds);
  const q = mesh.quaternion, p = mesh.position;
  q.set(q.z, q.w, -q.x, -q.y);
  p.set(stern.x/64-p.x*modelScale, stern.h/64+p.y*modelScale, -stern.y/64-p.z*modelScale);
}

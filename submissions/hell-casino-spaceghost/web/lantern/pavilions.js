// Match the private geometry in tables.py and arena/carve.py. The
// windows stay open. Only real horizontal surfaces intercept the ray.
export const pavilions = new Map();
function pavilion(key, id, layers, halfWidth = 232) {
  const ring = id >= 4;
  pavilions.set(key, {
    key, id, halfWidth, ring,
    vista: [null, "castle", "semaphore", "orangery", null, "waterline"][id],
    width: ring ? 64 : 58, height: ring ? 48 : 124,
    layers: layers.reduce((set, i) => set | (1<<i), 0),
  });
}
pavilion("crown-keep", 1, [2,8]);
pavilion("signal-yard", 2, [1,8]);
pavilion("winter-garden", 3, [2,9], 188);
pavilion("boiler-ring", 4, [0,5], 146);
pavilion("moonwake-ring", 5, [0,5], 146);

for (const [key,id,north] of [["bonded-freight",6,0],["dead-letter-quay",7,2240]]) {
  pavilions.set(key, { key, id, wide: true, width: 256, height: 192, east: 4800, north });
}

export const pavilionShader = `
uniform int room;
uniform float pitch;

void pavilionFinish() {
  vec2 q = (uv-.5)*vec2(2.,1.25);
  float slope = q.y+pitch;
  bool arena = room >= 4;
  bool roof = slope > 0.;
  if (abs(slope)<1.e-5 || (arena && roof)) discard;
  float depth = ((roof ? 164. : arena ? .14 : 0.)-eye.z)/slope;
  if (depth <= 0.) discard;
  vec2 right = vec2(forward.y,-forward.x);
  vec2 dir = forward+q.x*right;
  vec2 p = eye.xy+depth*dir;
  vec2 du = 2.*depth*right/resolution.x;
  vec2 dv = -1.25*depth*dir/(resolution.y*slope);
  int layer;
  vec2 period, sampleAt;
  if (arena) {
    if (abs(p.x) > 146. || abs(p.y) > 106.) discard;
    bool rim = abs(p.x)>112. || abs(p.y)>80.;
    layer = rim ? 5 : 0;
    // Align the long boards with the ring's nail heads and butt joints.
    period = rim ? vec2(96.) : vec2(136.,72.);
    sampleAt = (p+vec2(160.,120.))/5.;
  } else {
    if (abs(p.x) > (room == 3 ? 188. : 232.) || p.y < -264. || p.y > 228.) discard;
    layer = roof ? (room == 3 ? 9 : 8) : (room == 2 ? 1 : 2);
    period = vec2(roof ? 82. : room == 2 ? 72. : 96.);
    sampleAt = clamp((p+vec2(232.,264.))*vec2(1./8.,62./492.),
                     vec2(.5),vec2(57.5,61.5));
    if (roof) sampleAt.y += 62.;
  }
  if ((loaded & (1<<layer)) == 0) discard;
  vec3 finish = grain(p/period,du/period,dv/period,layer);
  float grey = dot(finish,vec3(.32,.55,.13));
  if (arena) {
    if (layer == 5 && room == 4) finish = mix(finish.bgr,vec3(1.3,.73,.48)*grey,.76);
    if (layer == 0) finish *= room == 4 ? vec3(.65,.65,.64) : vec3(.41,.55,.81);
  } else if (!roof) {
    if (room == 1) finish = mix(finish,vec3(1.06,.93,.77)*grey,.87);
    if (room == 2) finish *= vec3(.64,.77,.92);
    if (room == 3) finish *= vec3(.81,.91,.8);
    vec2 reach = room == 3 ? vec2(100.,66.) : vec2(161.,88.);
    vec2 r = p/reach, s = (abs(p)-vec2(0.,138.))/vec2(22.,17.);
    finish *= 1. - .39*exp(-dot(r*r,r*r)) - .2*exp(-dot(s,s));
  } else if (room == 2) {
    finish = mix(finish,vec3(.71,.93,1.17)*grey,.78);
  }
  vec2 size = vec2(textureSize(illumination,0));
  vec3 light = textureLod(illumination,sampleAt/size,0.).rgb*(255./128.);
  finish *= mix(vec3(1.),light,.9);
  if (!roof) {
    finish = coat(finish,p,du,dv,layer);
    finish = lacquer(finish,vec3(p,arena ? .14 : 0.),du,dv,layer);
  }
  color = vec4(finish,1.);
}`;

// The private cloud replaces Doom's two rectangular steps (36 and 40)
// with a low oval table. Keep Doom's sprite order, bearings and ceiling,
// but test each visible column against the new rail. Distance is measured
// along the camera's forward vector, as in the native scale calculation.
export function tableClip(room, eye, yaw) {
  const rx = room.kind === 2 ? 91 : 148;
  const ry = room.kind === 2 ? 61 : 81;
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const e = eye.x/rx, n = eye.y/ry, c = e*e+n*n-1;
  return (column, depth, native = 400) => {
    const slope = (column+.5-320)/320;
    const dx = sin+slope*cos, dy = cos-slope*sin;
    const x = dx/rx, y = dy/ry;
    const a = x*x+y*y, b = x*e+y*n;
    const disc = b*b-a*c;
    let limit = 400;
    if (disc>=0) {
      const half = Math.sqrt(disc);
      const near = (-b-half)/a, far = (-b+half)/a;
      if (near < depth && far > 0)
        limit = Math.min(limit, 200+(eye.h-26.4)*320/Math.min(far,depth));
    }
    // The two chair backs follow the same scallop as tables.py. Leave a
    // seated player's own chair behind the camera.
    for (let side=-1; side<=1; side+=2) {
      const t = (6+side*153-eye.y)/dy;
      if (!(t >= 2 && t < depth)) continue;
      const u = eye.x+dx*t;
      if (Math.abs(u) > 12.2) continue;
      const back = 34.4+2*Math.cos(.18*u);
      limit = Math.min(limit,200+(eye.h-back)*320/t);
    }
    return native+(limit-native)*(eye.fade ?? 1);
  };
}

// The two 576-unit runs meet at the crest of MAP01. Use the same six
// planes and curved vault as the 3D splats. Order the ray intersections
// front to back and differentiate the winning surface, never its neighbour.
export const gallery = `
uniform bool landing;

vec3 moonDye(vec3 fabric, int layer) {
  // Separate the gold thread from the red field of the runner.
  float l = dot(fabric,vec3(.48,.39,.13));
  float foil = smoothstep(.05,.5,fabric.g-.32*fabric.r);
  if (layer == 3) return mix(vec3(.12,.73,.69)*fabric.r,vec3(.88,1.18,1.28)*l,foil);
  if (layer == 0) return l * vec3(.51,.89,.97);
  if (layer == 8) return mix(vec3(.24,.79,1.21)*l,vec3(.88,1.18,1.35)*l,foil);
  return fabric;
}

void galleryFinish() {
  vec2 q = (uv-.5)*vec2(2.,1.25);
  vec2 side = vec2(forward.y,-forward.x);
  vec3 ray = vec3(forward+q.x*side,q.y);
  float t = 8192.;
  int face = 0;
  vec3 n = vec3(0.,0.,1.);
  if (ray.z < -.0001) {
    // The treads descend by eight units every 32 units beyond the
    // platform. If a riser crosses the ray first, stop on that riser.
    for (int k = 0; k<=5; ++k) {
      float depth = -(eye.z+8.*float(k))/ray.z;
      float y = eye.y+ray.y*depth;
      float end = k == 5 ? 576. : 128.+32.*float(k);
      if (depth <= 0. || abs(y) > end) continue;
      float startY = 96.+32.*float(k);
      if (k > 0 && abs(y) < startY && abs(ray.y) > .0001) {
        depth = (-sign(ray.y)*startY-eye.y)/ray.y;
        n = vec3(0.,1.,0.);
        face = 1;
      }
      t = depth;
      break;
    }
  } else if (ray.z > .0001) {
    // In scaled coordinates the barrel is the upper half of a circle.
    vec2 origin = (eye.xz-vec2(0.,128.))/vec2(220.,51.);
    vec2 dir = ray.xz / vec2(220.,51.);
    float a = dot(dir,dir), b = dot(origin,dir);
    float det = b*b-a*(dot(origin,origin)-1.);
    if (det > 0.) {
      float depth = (sqrt(det)-b)/a;
      vec2 disk = origin+depth*dir;
      if (depth > 0. && disk.y > 0.) {
        t = depth;
        n = vec3(disk.x/220.,0.,disk.y/51.);
        face = 2;
      }
    }
    // The spring of the vault meets a three-unit cornice on each side.
    float cap = (128.-eye.z)/ray.z;
    if (abs(eye.x+cap*ray.x) >= 220.) {
      t = cap;
      face = 2;
      n = vec3(0.,0.,1.);
    }
  }
  if (abs(ray.x) > .0001) {
    float depth = (sign(ray.x)*223.-eye.x)/ray.x;
    if (depth > 0. && depth < t) {
      t = depth;
      n = vec3(1.,0.,0.);
      face = 3;
    }
  }
  vec3 p = eye+t*ray;
  bool night = p.y > 0.;
  if (t >= 8192. || abs(p.y) > 576. || (face == 3 && night && p.z > 10.)) discard;
  vec3 du = vec3(2.*side/resolution.x,0.);
  vec3 dv = vec3(0.,0.,1.25/resolution.y);
  vec3 tilt = ray/dot(ray,n);
  vec3 dx = t*(du-tilt*dot(du,n)), dy = t*(dv-tilt*dot(dv,n));
  float row = clamp((p.y+576.)/8.,.5,143.5);
  vec2 sampleAt = vec2(clamp((p.x+224.)/8.,.5,55.5),row);
  vec2 st, sx, sy;
  int layer;
  if (face <= 1) {
    bool runner = abs(p.x) < 65.;
    float scale = runner ? 1./128. : 1./64.;
    st = p.xy;
    sx = dx.xy;
    sy = dy.xy;
    if (face == 1) {
      st.y += sign(p.y)*p.z;
      sx.y = sign(p.y)*dx.z;
      sy.y = sign(p.y)*dy.z;
    }
    st = (st+vec2(runner ? 16. : 0.,0.))*scale;
    sx *= scale;
    sy *= scale;
    layer = runner ? 3 : 0;
  } else if (face == 2) {
    float u = atan(p.x/220., (p.z-128.)/51.)/3.14159265;
    vec2 tangent = vec2((p.z-128.),-p.x)/(220.*51.*3.14159265);
    st = vec2(u*10.,p.y/96.);
    sx = vec2(10.*dot(tangent,dx.xz),dx.y/96.);
    sy = vec2(10.*dot(tangent,dy.xz),dy.y/96.);
    sampleAt = vec2(clamp((u+.5)*56.,.5,55.5),row+144.);
    layer = 8;
  } else {
    bool silk = p.z >= 46. && p.z < 109. && abs(mod(p.y,96.)-48.) < 36.;
    layer = night ? 5 : silk ? 4 : 7;
    vec2 pitch = night ? vec2(1./128.) : vec2(1./96.,-1./96.);
    st = (p.yz-vec2(0.,125.))*pitch;
    sx = dx.yz*pitch;
    sy = dy.yz*pitch;
    float h = clamp((p.z+40.)/8.,.5,night ? 5.5 : 21.5);
    sampleAt = vec2(h+(p.x>0. ? 28. : 0.),row+288.);
  }
  vec2 extent = vec2(textureSize(illumination,0));
  sampleAt.x += extent.x-56.;
  vec3 value = textureLod(illumination,sampleAt/extent,0.).rgb*(255./128.);
  vec3 finish = (loaded & (1<<layer)) == 0 ? vec3(.38,.24,.16) : grain(st,sx,sy,layer);
  if (night) finish = moonDye(finish,layer);
  else if (layer==0) finish *= vec3(.94,.81,.76);
  if (face == 1) finish *= .76;
  float occlusion = .72+.28*smoothstep(0.,20.,223.-abs(p.x));
  if (face == 3) occlusion = 1.;
  finish *= mix(vec3(1.),value,.90);
  if (face==0) {
    finish = coat(finish,p.xy,dx.xy,dy.xy,layer);
    if (layer==0) finish = lacquer(finish,p,dx.xy,dy.xy,layer);
  }
  color = vec4(occlusion*finish,1.);
}
`;

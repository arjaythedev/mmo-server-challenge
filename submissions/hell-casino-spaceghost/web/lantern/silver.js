import { size as tileSize } from "./tiles.js";

// Re-evaluate the actual SPZ from an eye below the floor. In SPZ
// coordinates north is -Z. In the light map north is the second axis.
const vertex = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in ivec4 shape;
layout(location=1) in uvec2 paint;
layout(location=2) in uvec3 sh0;
layout(location=3) in uvec3 sh1;
layout(location=4) in uvec3 sh2;
layout(location=5) in uvec3 sh3;
layout(location=6) in uvec3 sh4;
layout(location=7) in uvec3 sh5;
layout(location=8) in vec2 corner;
uniform vec4 pose[10];
uniform bool fixedFrame;
uniform vec3 observer;
uniform vec4 patchView;
uniform vec4 bounds;
uniform vec4 surface;
out vec2 delta;
flat out vec4 energy;

vec4 bytesOf(uint word) {
  return vec4((uvec4(word)>>uvec4(0,8,16,24))&255u);
}
vec3 band(uvec3 c, vec4 y) {
  vec4 a = bytesOf(c.x)-128., b = bytesOf(c.y)-128., d = bytesOf(c.z)-128.;
  return mat4x3(a.xyz,vec3(a.w,b.xy),vec3(b.zw,d.x),d.yzw)*y;
}

// Same order and normalization as glassworks/harmonics.blood. The
// direction is the ray from the virtual eye to this particular splat.
vec3 tint(vec3 ray) {
  float x = ray.x, y = ray.y, z = ray.z;
  float xx = x*x, yy = y*y, zz = z*z;
  vec3 sh = band(sh0,vec4(-.48860251*y,.48860251*z,-.48860251*x,1.09254843*x*y));
  sh += band(sh1,vec4(-1.09254843*y*z,.31539157*(3.*zz-1.),-1.09254843*x*z,.54627422*(xx-yy)));
  sh += band(sh2,vec4(-.59004359*y*(3.*xx-yy),2.89061144*x*y*z,-.4570458*y*(5.*zz-1.),.37317633*z*(5.*zz-3.)));
  sh += band(sh3,vec4(-.4570458*x*(5.*zz-1.),1.44530572*z*(xx-yy),-.59004359*x*(xx-3.*yy),2.50334294*x*y*(xx-yy)));
  sh += band(sh4,vec4(-1.77013077*y*z*(3.*xx-yy),.9461747*x*y*(7.*zz-1.),
    -.66904654*y*z*(7.*zz-3.),.10578555*(zz*(35.*zz-30.)+3.)));
  sh += band(sh5,vec4(-.66904654*x*z*(7.*zz-3.),.47308735*(xx-yy)*(7.*zz-1.),
    -1.77013077*x*z*(xx-3.*yy),.62583574*(xx*xx-6.*xx*yy+yy*yy)));
  vec3 dc = (bytesOf(paint.y).rgb/255.-.5)*(.28209479/.15);
  vec3 rgb = clamp(.5+dc+sh/128.,0.,1.);
  return mix(rgb/12.92,pow((rgb+.055)/1.055,vec3(2.4)),step(.04045,rgb));
}

vec4 rotation(uint bits) {
  int major = int(bits >> 30);
  vec4 q = vec4(0.);
  for (int i=3;i>=0;--i) {
    if (i == major) continue;
    float n = float(bits&511u)*(.70710678/511.);
    q[i] = (bits&512u) == 0u ? n : -n;
    bits >>= 10;
  }
  q[major] = sqrt(max(0.,1.-dot(q,q)));
  return q;
}

mat3 basis(vec4 q) {
  float x=q.x,y=q.y,z=q.z,w=q.w;
  return mat3(
    1.-2.*(y*y+z*z), 2.*(x*y+z*w), 2.*(x*z-y*w),
    2.*(x*y-z*w), 1.-2.*(x*x+z*z), 2.*(y*z+x*w),
    2.*(x*z+y*w), 2.*(y*z-x*w), 1.-2.*(x*x+y*y));
}

void main() {
  int i = 0;
  if (!fixedFrame) i = int(paint.y>>24)*2;
  vec4 piece = pose[i];
  mat3 frame = mat3(1.);
  vec3 p = vec3(shape.xyz)*(piece.w/1024.);
  if (!fixedFrame) {
    frame = basis(pose[i+1]);
    p = frame*p;
  }
  p += piece.xyz;
  p.y -= surface.x;
  vec3 ray = p-vec3(observer.x,-observer.z,-observer.y);
  if (p.y < 0. || ray.y < .01 || p.y <= surface.w) {
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  vec2 slope = vec2(ray.x,-ray.z)/ray.y;
  vec2 centre = observer.xy+observer.z*slope;

  // Differentiate the ray/plane intersection and project the three
  // rotated axes. Keep the cross term for tilted and glancing splats.
  mat3 axes = basis(rotation(uint(shape.w)));
  if (!fixedFrame) axes = frame*axes;
  vec4 m = bytesOf(paint.x);
  vec3 sigma = 64.*piece.w*exp(m.xyz/16.-10.)*(observer.z/ray.y);
  vec3 a = (vec3(1.,-slope.x,0.)*axes)*sigma;
  vec3 b = (vec3(0.,-slope.y,-1.)*axes)*sigma;
  float xx=dot(a,a), xy=dot(a,b), yy=dot(b,b);
  float det = max(0.,xx*yy-xy*xy);
  // Integrate over the texel before the Cholesky factorization. The
  // determinant ratio keeps the footprint's integrated energy constant.
  // The image of a point H units above the plane moves by
  // 2*H*eye/(H+eye) for a small change in surface slope at normal
  // incidence. Tilt stretches it along the eye ray. Carry this extra
  // covariance through the same determinant correction as the pixel.
  if (surface.y > 0.) {
    bool iron = surface.x == .14 && (abs(centre.x)>112. || abs(centre.y)>80.);
    float roughness = iron ? .024 : surface.y;
    float gap = observer.z*p.y/ray.y;
    float blur = roughness*gap;
    float variance = blur*blur;
    float angle = dot(slope,slope);
    float stretch = min(angle,3.);
    float k = variance*stretch*(2.+stretch)/max(1.e-6,angle);
    xx += variance + k*slope.x*slope.x;
    xy += k*slope.x*slope.y;
    yy += variance + k*slope.y*slope.y;
  }
  xx += surface.z;
  yy += surface.z;
  float weight = (m.w/255.)*sqrt(det/max(xx*yy-xy*xy,1.e-16));
  // Bound the quad by the same opacity contour as the fragment test.
  // A wide, faint lobe may disappear entirely after filtering. Keep a
  // small rounding margin at the cutoff to retain the boundary samples.
  if (weight < .5/255.) {
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  float extent = sqrt(2.*log(max(1.,510.*weight)))+.002;
  vec2 reach = extent*sqrt(vec2(xx,yy));
  // Each stair plane spans both halves of the gallery. Omit splats
  // falling wholly in the gap, retaining enough border for the two
  // largest bilinear footprints admitted by the mip cap below.
  if (surface.x<0. && patchView.y==0.) {
    float guard = surface.x==-40. ? 128. : 64.;
    if (abs(centre.y)+reach.y < 96.-4.*surface.x-guard) {
      gl_Position=vec4(2.,2.,2.,1.);
      return;
    }
  }
  if (any(greaterThan((abs(centre-patchView.xy)-reach)*patchView.zw,vec2(1.)))) {
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  // Each normal points into the expanded view. Include any
  // ellipsoid touching it, plus the minimum filtered footprint.
  vec2 r = centre-observer.xy;
  if (min(dot(bounds.xy,r),dot(bounds.zw,r)) < -length(reach)-6.) {
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  float u = sqrt(xx), v = xy/u;
  mat2 root = mat2(u,v,0.,sqrt(max(0.,yy-v*v)));
  delta = (corner*2.-1.)*extent;
  vec2 f = (centre-patchView.xy+root*delta)*patchView.zw;
  // A small bias admits brass appliqués resting against a wall.
  float depth = max(0.,p.y-1.5);
  gl_Position=vec4(f,(depth-observer.z)/(depth+observer.z),1.);
  if (!fixedFrame) ray = ray*frame;
  energy=vec4(tint(normalize(ray)),1.)*weight;
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 delta;
flat in vec4 energy;
out vec4 color;
void main() {
  float power=exp(-.5*dot(delta,delta));
  if (energy.a*power<.5/255.) discard;
  color=energy*power;
}`;

// Looking across a board moves the reflection more rapidly along one
// axis than the other. The derivatives are in map units per screen pixel.
// Integrate the narrow coat and its broader lobe in premultiplied light.
export const reflected = `
uniform highp sampler2D instrument;
uniform vec4 mirrorArea[7]; // world centre, pixels per map unit, weight
uniform vec4 viewport[7];   // lower left and dimensions in texels
uniform vec2 foot;
uniform int finishKind;    // matte, instrument, pavilion, quay, landing, promenade
// An image is stored in linear, premultiplied light. Return transparent
// black outside its support, including a mip-safe border at other planes.
vec4 sampleMirror(int plane, vec3 p, vec2 pixel, bool tile, bool iron) {
  vec4 area = mirrorArea[plane];
  if (area.w <= 0.) return vec4(0.);
  vec4 cut = viewport[plane];
  float texels = area.z;
  vec2 local = (p.xy-area.xy)*texels;
  vec2 edge = .5*cut.zw-abs(local);
  float margin = min(edge.x,edge.y);
  if (margin<=0.) return vec4(0.);
  float coverage = area.w;
  if (finishKind == 3 || finishKind == 5) {
    // Keep edge fades fixed in world space at either resolution.
    float border = 12.;
    if (plane==0) border = (finishKind==5 ? 70.4 : 88.)*texels;
    else if (finishKind==3) border *= cut.z/(plane<=2 ? 576. : 64.);
    coverage *= smoothstep(0.,border,margin);
  }
  vec2 st = (cut.xy+.5*cut.zw+local)/vec2(textureSize(instrument,0));
  float spread = .09;
  if (finishKind==1 || plane==6) {
    // A virtual point at height H below the floor appears at fraction t
    // of its distance to the eye. Then t H = (1-t) eye.z.
    vec2 ray = foot-eye.xy;
    float gap = max(0.,dot(foot-p.xy,ray)/max(dot(ray,ray),1.))*eye.z;
    float roughness = tile ? .012 : iron ? .024 : .04;
    spread = .18+roughness*gap;
  }
  float level = log2(texels*max(max(pixel.x,pixel.y),spread*2.8));
  float cap = finishKind>=3 ? floor(log2(max(margin/2.,1.))) : 16.;
  return coverage * mix(textureLod(instrument,st,min(level,cap)),
                        textureLod(instrument,st,min(level+1.85,cap)),tile ? .12 : .23);
}

vec3 lacquer(vec3 paint, vec3 p, vec2 dx, vec2 dy, int layer) {
  if (finishKind == 0 || (layer>2 && layer!=5)) return paint;
  int plane = 0;
  if (finishKind == 4) {
    plane = clamp(int(round(-p.z/8.)),0,5);
  } else if (abs(p.z)>.25) {
    int z = int(round(p.z));
    if (finishKind == 5) {
      // The raised parquet steps are north of the saloon. The iron
      // treads on the opposite end of the ship descend below the deck.
      if (z < -36 || z > 24 || abs(z)%12!=0) return paint;
      plane = z>0 ? z/12 : 2-z/12;
    } else if (finishKind == 3) {
      plane = z==6 ? 1 : z==12 ? 2 : z==8 ? 3 : z==16 ? 4 : z==24 ? 5 : -1;
      if (plane<0) return paint;
    } else return paint;
  }
  bool tile = layer==2, iron = layer==5;
  vec2 pixel = vec2(length(dx),length(dy));
  vec4 light = sampleMirror(plane,p,pixel,tile,iron);
  if (finishKind == 5 && plane==0 && mirrorArea[6].w>0.) {
    vec4 live = sampleMirror(6,p,pixel,tile,iron);
    light = live + light*(1.-live.a);
  }
  if (light.a<=0.) return paint;
  vec3 v = normalize(eye-p);
  float glancing = 1.-v.z;
  // The mirror-backed enamel and brushed metal are brighter than
  // the varnish over the two wood finishes.
  float f0 = tile ? .29 : iron ? .4 : layer==1 ? .16 : .11;
  float fresnel = f0+(1.-f0)*glancing*glancing*glancing*glancing*glancing;
  float strength = tile ? .96 : iron ? .82 : .65;
  // The surface map stores sRGB. Match the transfer function used to
  // decode the splat colors before compositing the two in linear light.
  vec3 base = mix(paint/12.92, pow((paint+.055)/1.055,vec3(2.4)), step(.04045,paint));
  vec3 delta = light.rgb-base*light.a;
  vec3 coated = clamp(base+delta*(strength*fresnel),0.,1.);
  return mix(12.92*coated,1.055*pow(coated,vec3(1./2.4))-.055,step(.0031308,coated));
}`;

// Draw the native walls into the mirror's depth buffer. A ray from
// below a board first crosses the mirror plane, then the wall, then
// anything hidden behind it. The near clip removes geometry below the
// plane. Perspective interpolation preserves depth along sloping rays.
const barriers = `#version 300 es
layout(location=0) in vec3 point;
uniform vec4 patchView;
uniform vec3 observer;
uniform float plane;
void main() {
  float height = point.z-plane;
  float w = height+observer.z;
  vec2 uv = (observer.xy-patchView.xy)*w + (point.xy-observer.xy)*observer.z;
  gl_Position=vec4(uv*patchView.zw,height-observer.z,w);
}`;

const matte = `#version 300 es
precision highp float;
out vec4 color;
void main() { color=vec4(0.); }`;

function walls(gl,link) {
  const program = link(gl,matte,barriers);
  const eye = gl.getUniformLocation(program,"observer");
  const origin = gl.getUniformLocation(program,"patchView");
  const height = gl.getUniformLocation(program,"plane");
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  let last;
  return (charts,x,y,h,z,cx,cy,sx,sy) => {
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    if (charts !== last) {
      const points = new Float32Array(18*charts.length);
      let i = 0;
      function corner(x,y,h) {
        points[i++]=32*x; points[i++]=32*y; points[i++]=h;
      }
      for (const [a,b,c,d,low,high] of charts) {
        corner(a,b,low); corner(c,d,low); corner(a,b,high);
        corner(c,d,low); corner(c,d,high); corner(a,b,high);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      gl.bufferData(gl.ARRAY_BUFFER,points,gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
      gl.bindBuffer(gl.ARRAY_BUFFER,null);
      last = charts;
    }
    gl.uniform4f(origin,cx,cy,sx,sy);
    gl.uniform3f(eye,x,y,h-z);
    gl.uniform1f(height,z);
    gl.colorMask(false,false,false,false);
    gl.drawArrays(gl.TRIANGLES,0,6*charts.length);
    gl.colorMask(true,true,true,true);
  };
}

// The ten risers block reflected light from the higher boards. Use
// the same 32-unit coordinates as the wall charts, with signed heights.
const risers = [];
for (const side of [-1,1]) for (let k=0; k<5; ++k) {
  const y = side*(4+k);
  risers.push([-7,y,7,y,-8*(k+1),-8*k]);
}

// Bound the horizontal ray cone of galleryFinish against the stair.
// Each candidate is one tread on one side. If its full width falls
// behind the camera, outside either side plane, or below an earlier
// tread from this eye, it cannot contribute a single floor sample.
export function visibleTreads(x,y,h,yaw) {
  const east = Math.sin(yaw), north = Math.cos(yaw);
  const dx = east*224, dy = north*224;
  function seen(k,side) {
    const bottom = k ? 96+32*k : 0;
    const top = k===5 ? 576 : 128+32*k;
    const mid = side*(bottom+top)*.5;
    const half = (top-bottom)*.5;
    const u = mid-y;
    // The lowest screen ray descends .625 units per unit forward.
    // Leave a full map unit of slack for the shader's f32 arithmetic.
    const drop = h+8*k;
    if (north*u-east*x+Math.abs(dx)+Math.abs(north)*half < 1.6*drop-1) return false;
    for (const sign of [-1,1]) {
      const a = east+sign*north, b = north-sign*east;
      if (b*u-a*x+Math.abs(dx+sign*dy)+Math.abs(b)*half < -1) return false;
    }
    for (let j=0; j<k; ++j) {
      const t = (h+8*j)/drop;
      if (t>0 && Math.abs(y+t*u)+t*half < 127+32*j) return false;
    }
    return true;
  }
  let bits = 0;
  for (let k=0;k<=5;++k) if (seen(k,-1) || seen(k,1)) bits |= 1<<k;
  return bits;
}

// The lift has two flat steps. Only Bonded Freight has the three
// narrow iron treads on its western boundary. Draw just the heights
// that appear on the current native floor mask.
const levels = [0,6,12,8,16,24];
const deckLevels = [0,12,24,-12,-24,-36];
function visibleLevels(facets,heights) {
  let bits = 0;
  for (let i=4; i<facets.length; i+=4) {
    if (facets[i+1] !== 2 || facets[i] === 4 || facets[i] === 5) continue;
    const z = ((facets[i+2] | facets[i+3]<<8) << 16) >> 16;
    const index = heights.indexOf(z);
    if (index >= 0) bits |= 1 << index;
  }
  return bits;
}

// A ray moves monotonically across the square tile grid. At each
// boundary its taxicab distance from the origin tile grows by one.
// Draw in reverse order, retaining the baked height order within each
// tile. The cabinets are separate foreground meshes on those tiles.
function backToFront(parts,x,y,carrier) {
  const col = Math.round(x/tileSize), row = Math.round(y/tileSize);
  function distance({pose:p,fitting}) {
    return fitting ? Math.hypot(x-p[0],y+p[2])/2048
      : 1+Math.abs(col-p[0]/tileSize)+Math.abs(row+p[2]/tileSize);
  }
  const visible = parts.slice();
  if (carrier) visible.push(carrier);
  return visible.sort((a,b) => distance(b)-distance(a));
}

// One texture holds a room or the visible deck and its moving instrument.
export function silver(gl,link,floor,software) {
  const t = gl.TEXTURE_2D;
  gl.uniform1i(gl.getUniformLocation(floor,"instrument"),13);
  const area = gl.getUniformLocation(floor,"mirrorArea[0]");
  const viewport = gl.getUniformLocation(floor,"viewport[0]");
  const areas = new Float32Array(28), tiles = new Float32Array(28);
  const foot = gl.getUniformLocation(floor,"foot");
  const finish = gl.getUniformLocation(floor,"finishKind");
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE13);
  gl.bindTexture(t,texture);
  gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texImage2D(t,0,gl.RGBA8,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  let full, span, rows, material, half, depth, clip, completed = 0;
  let view, fixedFrame, patch, camera, geometry, target, corners, last, failed;
  let x0, y0, h0, size, strength, cx, cy, ex, ey;
  let bounds, cropped, bearing;
  function setup() {
    view = link(gl,fragment,vertex);
    fixedFrame = gl.getUniformLocation(view,"fixedFrame");
    patch = gl.getUniformLocation(view,"patchView");
    bounds = gl.getUniformLocation(view,"bounds");
    camera = gl.getUniformLocation(view,"observer");
    geometry = gl.getUniformLocation(view,"pose[0]");
    material = gl.getUniformLocation(view,"surface");
    target = gl.createFramebuffer();
    corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,corners);
    gl.bufferData(gl.ARRAY_BUFFER,new Uint8Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER,null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,t,texture,0);
    gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(t,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(t,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    half = gl.getExtension("EXT_color_buffer_float");
  }
  function resolution(width,side,district) {
    if (span === width && rows === side && !!depth === district) return;
    span = width;
    rows = side;
    gl.texImage2D(t,0,half ? gl.RGBA16F : gl.RGBA8,width,side,0,
      gl.RGBA,half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,null);
    if (district) {
      depth ??= gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,width,side);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
      gl.bindRenderbuffer(gl.RENDERBUFFER,null);
    } else if (depth) {
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,null);
      gl.deleteRenderbuffer(depth);
      depth = null;
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
      throw Error("No reflection target");
  }
  const bank = new Map();
  function retire(frame) {
    for (const [key,slot] of bank) {
      if (frame?.vertices===key || frame?.live?.vertices===key || frame?.carrier?.vertices===key ||
          frame?.panels?.some(p => p.vertices===key)) continue;
      gl.deleteVertexArray(slot.vao);
      gl.deleteBuffer(slot.buffer);
      bank.delete(key);
    }
  }
  function stamp({vertices,pose},fixed) {
    let slot = bank.get(vertices);
    if (!slot) {
      slot = {vao:gl.createVertexArray(),buffer:gl.createBuffer()};
      bank.set(vertices,slot);
      gl.bindVertexArray(slot.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER,corners);
      gl.enableVertexAttribArray(8);
      gl.vertexAttribPointer(8,2,gl.UNSIGNED_BYTE,false,0,0);
      gl.bindBuffer(gl.ARRAY_BUFFER,slot.buffer);
      gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
      for (let i=0;i<8;++i) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribDivisor(i,1);
        gl.vertexAttribIPointer(i,i===0 ? 4 : i===1 ? 2 : 3,
          i===0 ? gl.INT : gl.UNSIGNED_INT,96,i===1 ? 16 : 12*i);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER,null);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Cannot upload reflection splats");
    } else gl.bindVertexArray(slot.vao);
    gl.uniform1i(fixedFrame,fixed ? 1 : 0);
    gl.uniform4fv(geometry,pose);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,vertices.length/24);
  }
  function reflect(x,y,h,frame,charts,wanted,reuse) {
    gl.activeTexture(gl.TEXTURE13);
    if (!view) setup();
    gl.bindFramebuffer(gl.FRAMEBUFFER,target);
    const ring = frame.room === 4 || frame.room === 5;
    const district = !!charts;
    const stairs = frame.room === -1;
    const deck = frame.panels;
    const deckSide = full ? 2048 : 1280;
    const side = software ? 160 : stairs ? 1216 : deck ? deckSide : frame.room ? 1152 : 640;
    const width = deck ? side+1152 : stairs ? 1536 : district ? side+768 : side;
    // Scale the whole atlas on one grid. World coordinates, chart
    // bounds, wall depths and lamp positions stay in map units.
    const density = full && !deck ? 2 : 1;
    // The area above the five deck bands can hold a larger
    // instrument without enlarging the promenade texture.
    const instrument = full ? 1152 : 640;
    resolution(width*density,side*density,district);
    if (reuse) {
      // When only the instrument moves, retain the much larger static
      // reflection and the stair bands. Only the stand needs a new map.
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(side,640,instrument,instrument);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
      areas[27] = 0;
    } else {
      gl.clear(gl.COLOR_BUFFER_BIT | (district ? gl.DEPTH_BUFFER_BIT : 0));
      areas.fill(0);
    }
    if (district) {
      clip ??= walls(gl,link);
      gl.enable(gl.DEPTH_TEST);
    }
    const ordered = deck && !reuse && backToFront(deck,x,y,frame.carrier);
    gl.useProgram(view);
    if (cropped) {
      const a = bearing-Math.PI/9, b = bearing+Math.PI/9;
      gl.uniform4f(bounds,Math.sin(a),Math.cos(a),Math.sin(b),Math.cos(b));
    } else gl.uniform4f(bounds,0,0,0,0);
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    function project(index,plane,slope,px,py,width,height,ox,oy,texels,opacity) {
      if (opacity<=0 || h <= plane || !(wanted & (1<<index))) return;
      width *= density; height *= density;
      ox *= density; oy *= density;
      texels *= density;
      areas.set([px,py,texels,opacity],4*index);
      tiles.set([ox,oy,width,height],4*index);
      const sx = 2*texels/width, sy = 2*texels/height;
      gl.viewport(ox,oy,width,height);
      if (district) {
        clip(charts,x,y,h,plane,px,py,sx,sy);
        gl.depthMask(false);
      }
      gl.useProgram(view);
      gl.uniform4f(patch,px,py,sx,sy);
      gl.uniform3f(camera,x,y,h-plane);
      const threshold = deck && index!==6 ? 1.5 : plane>=6 ? 2 : -1;
      gl.uniform4f(material,plane,slope,1/(12*texels*texels),threshold);
      gl.enable(gl.BLEND);
      if (!deck) stamp(frame,frame.room && !frame.moving);
      else if (index===6) stamp(frame.live);
      else for (const panel of ordered) stamp(panel,panel!==frame.carrier);
      gl.disable(gl.BLEND);
      if (district) gl.depthMask(true);
    }
    if (deck) {
      if (!reuse) {
        const grid = side/1024;
        const px = Math.round(x*grid)/grid, py = Math.round(y*grid)/grid;
        project(0,0,.018,px,py,side,side,0,0,grid,1);
        for (let i=1;i<=5;++i) {
          const north = i<=2 ? 2528+64*i : -2336-64*i;
          const distance = Math.hypot(Math.max(0,Math.abs(x)-512),y-north);
          const opacity = Math.min(1,(608-distance)/120);
          project(i,deckLevels[i],i<=2 ? .04 : .024,0,north,1152,128,side,(i-1)*128,1,opacity);
        }
      }
      if (frame.live)
        project(6,0,0,cx,cy,instrument,instrument,side,640,instrument/size,
                Math.min(1,(600-Math.hypot(ex-x,ey-y))/140));
    } else if (stairs) {
      // The lowest boards span both ends of the gallery. Each inner
      // plane fits a shorter patch, including a guard for the mip chain.
      project(5,-40,.04,0,0,512,1216,0,0,1,1);
      project(0,  0,.04,0,0,512,320,512,0,1,1);
      project(1, -8,.04,0,0,512,384,512,320,1,1);
      project(2,-16,.04,0,0,512,448,512,704,1,1);
      project(3,-24,.04,0,0,512,512,1024,0,1,1);
      project(4,-32,.04,0,0,512,576,1024,512,1,1);
    } else if (district) {
      // A 1152-square moving map, two 576-square lift maps and
      // three 64-wide strips for the iron steps. Snap the moving
      // axes to whole texels to keep fine detail stable while walking.
      const px = Math.round(x*density)/density, py = Math.round(y*density)/density;
      project(0,0,.012,px,py,side,side,0,0,1,1);
      const weight = Math.min(1,(640-Math.hypot(x,y))/144);
      for (let i=1; i<=2; ++i) {
        const span = i===1 ? 320 : 160;
        project(i,levels[i],.04,0,0,576,576,side,(i-1)*576,576/span,weight);
      }
      if (frame.room===6) {
        for (let i=3; i<=5; ++i) {
          const west = -944-32*(i-3);
          const opacity = Math.min(1,(560-Math.abs(x-west))/136);
          project(i,levels[i],.024,west,py,64,side,side+576+64*(i-3),0,1,opacity);
        }
      }
    } else {
      const slope = !frame.room ? 0 : ring || frame.room===2 ? .04 : .012;
      project(0,ring ? .14 : 0,slope,cx,cy,side,side,0,0,side/size,1);
    }
    if (district) gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.bindVertexArray(null);
    gl.generateMipmap(t);
  }
  function draw(x,y,h,frame,charts,facets,yaw) {
    if (failed) return;
    const stairs = frame?.room === -1;
    if (stairs) charts = risers;
    const district = frame && charts;
    const deck = frame?.panels;
    const wanted = stairs ? visibleTreads(x,y,h,yaw) : district && facets ? visibleLevels(facets,deck ? deckLevels : levels) : 1;
    // The floor doubles its sampling width when the camera settles.
    // Keep full detail at 4K, including a stationary resize or a moving
    // instrument over a stationary room. The world footprint stays fixed.
    const large = !software && gl.drawingBufferWidth>=3072;
    const still = large===full && x===x0 && y===y0 && h===h0 && !(wanted & ~completed) &&
      (!cropped || Math.cos(yaw-bearing) >= Math.cos(Math.PI/18));
    full = large;
    if (last===frame && still) return;
    const reuse = still && strength && deck && last?.panels===deck && last.carrier===frame.carrier;
    if (last!==frame) retire(frame);
    completed = wanted;
    last = frame;
    x0=x; y0=y; h0=h;
    strength = 0;
    if (!frame || h<=(stairs ? -40 : deck ? -36 : 0)) return;
    // 45 degrees each side of the view, 10 to turn on the spot and
    // 15 for mip filtering. Only crop if the farthest sample is within
    // 22 eye heights. Otherwise even the last mip may be visible.
    cropped = full && frame.room>0 && frame.room<=5 &&
      Math.hypot(x,y)+384 <= 22*(h-.14);
    bearing = yaw;
    const pose = deck ? frame.live?.pose : frame.pose;
    ex = pose ? pose[0] : 0;
    ey = pose ? -pose[2] : 0;
    const d = Math.hypot(ex-x,ey-y);
    if (!district && d>=600) return;
    // Reserve the space between the stand and the observer for the
    // mirrored upper works, plus a margin around the foot on all sides.
    if (!deck && frame.room) {
      // Keep the walls, seats and pillars on a stable world grid.
      size = frame.room>=4 ? 304 : 512;
      cx = 0;
      cy = frame.room>=4 ? 0 : -18;
    } else {
      size = 94+.85*d;
      cx = ex+.425*(x-ex);
      cy = ey+.425*(y-ey);
    }
    try {
      reflect(x,y,h,frame,charts,wanted|64,reuse);
      strength = district ? 1 : Math.min(1,(600-d)/140);
      areas[3] *= strength;
    } catch(e) {
      if (gl.isContextLost()) throw e;
      failed = true;
      retire();
      gl.bindTexture(t,texture);
      gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texImage2D(t,0,gl.RGBA8,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.colorMask(true,true,true,true);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      console.warn("Keeping a matte floor",e.message);
    }
  }
  function bind() {
    if (strength) {
      gl.uniform4fv(area,areas);
      gl.uniform4fv(viewport,tiles);
      gl.uniform2f(foot,ex,ey);
      gl.uniform1i(finish,last.panels ? 5 : last.room===-1 ? 4 : last.room>=6 ? 3 : last.room ? 2 : 1);
    } else gl.uniform1i(finish,0);
  }
  return {
    draw, bind, changed: frame => !failed && last!==frame,
    reflectsCart: () => !!(strength && (last.carrier || last.moving)),
  };
}

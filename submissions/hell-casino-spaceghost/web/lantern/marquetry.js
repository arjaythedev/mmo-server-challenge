// The first pass samples Blood's degree-four spherical harmonic field on
// the MAP01 grid. Re-evaluate only when the eye moves. A turn in place
// changes the set of cells in view, but the outgoing direction at each
// sample is identical. Both engines use the same world-space response.
import { wallCharts } from "./charts.js";
import { pavilionShader } from "./pavilions.js";
import { floorLights, gloss } from "./varnish.js";
import { closeups } from "./closeups.js";
import { silver, reflected } from "./silver.js";
import { gallery } from "./gallery.js";
import { weight } from "./ellipse.js";
import { bay, left, right, bottom, aisles, barriers } from "./tiles.js";

const width = 5*(right-left)+56, height = 2*aisles.length;
const grid = `
const vec2 start = vec2(${left*bay}.,${bottom*bay}.);
const vec2 extent = vec2(${(right-left)*bay}.,${height*bay/2}.);`;

const harmonics = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform vec3 eye;
uniform sampler2DArray field;
out vec4 light;
vec3 harmonic(ivec3 block, int x, int y) {
  vec3 sh = texelFetch(field,block+ivec3(x,y,0),0).rgb;
  return (sh*255.-128.)/128.;
}

// Three RGB planes hold the mean, fine position and a 24-bit address.
// The three alpha bytes complete the coordinates. Address zero selects a
// constant. The low bit requests two extra rows after the first eight terms.
void main() {
  ivec2 tile = ivec2(gl_FragCoord.xy);
  vec4 dc = texelFetch(field, ivec3(tile, 0), 0);
  if (dc.a == 1.) { light = vec4(.5,.5,.5,1.); return; }
  vec4 id = texelFetch(field,ivec3(tile,2),0);
  int code = int(dot(round(id.rgb*255.),vec3(1.,256.,65536.)));
  vec3 response = .5+(dc.rgb-.5)*(.28209479/.15);
  if (code == 0) { light=vec4(response,1.); return; }
  ivec2 size = textureSize(field,0).xy;
  int slot = (code>>1)-1;
  int columns = size.x/8, run = slot/size.y;
  ivec3 block = ivec3((run%columns)*8,slot%size.y,3+run/columns);
  vec4 lo = texelFetch(field,ivec3(tile,1),0);
  vec3 hi = round(vec3(dc.a,lo.a,id.a)*255.)-1.;
  vec3 pos = hi*256.+round(lo.rgb*255.)-8192.;
  vec3 d = normalize((pos-eye).xzy*vec3(1.,1.,-1.));
  float x = d.x, y = d.y, z = d.z;
  float xx = x*x, yy = y*y, zz = z*z;
  response += harmonic(block,0,0) * (-0.48860251*y);
  response += harmonic(block,1,0) * (0.48860251*z);
  response += harmonic(block,2,0) * (-0.48860251*x);
  response += harmonic(block,3,0) * (1.09254843*x*y);
  response += harmonic(block,4,0) * (-1.09254843*y*z);
  response += harmonic(block,5,0) * (0.31539157*(3.*zz-1.));
  response += harmonic(block,6,0) * (-1.09254843*x*z);
  response += harmonic(block,7,0) * (0.54627422*(xx-yy));
  if ((code & 1) != 0) {
    response += harmonic(block,0,1) * (-0.59004359*y*(3.*xx-yy));
    response += harmonic(block,1,1) * (2.89061144*x*y*z);
    response += harmonic(block,2,1) * (-0.4570458*y*(5.*zz-1.));
    response += harmonic(block,3,1) * (0.37317633*z*(5.*zz-3.));
    response += harmonic(block,4,1) * (-0.4570458*x*(5.*zz-1.));
    response += harmonic(block,5,1) * (1.44530572*z*(xx-yy));
    response += harmonic(block,6,1) * (-0.59004359*x*(xx-3.*yy));
    response += harmonic(block,7,1) * (2.50334294*x*y*(xx-yy));
    response += harmonic(block,0,2) * (-1.77013077*y*z*(3.*xx-yy));
    response += harmonic(block,1,2) * (0.9461747*x*y*(7.*zz-1.));
    response += harmonic(block,2,2) * (-0.66904654*y*z*(7.*zz-3.));
    response += harmonic(block,3,2) * (0.10578555*(zz*(35.*zz-30.)+3.));
    response += harmonic(block,4,2) * (-0.66904654*x*z*(7.*zz-3.));
    response += harmonic(block,5,2) * (0.47308735*(xx-yy)*(7.*zz-1.));
    response += harmonic(block,6,2) * (-1.77013077*x*z*(xx-3.*yy));
    response += harmonic(block,7,2) * (0.62583574*(xx*xx-6.*xx*yy+yy*yy));
  }
  light = vec4(response,1.);
}`;

// The native mask selects a surface per fragment. Intersect each camera
// ray with that plane and differentiate the hit analytically. Adjacent
// fragments may be on a different stair tread or at right angles.
const finishes = ["HCPLANK","HCPARQ","HCTILE","HCRUNNER","HCDAMASK","HCIRON",
  "MAHOGANY","ROSEWOOD","HCCOFF","HCGLASS"];
const transom = finishes.length;
export const grain = `vec3 splats(vec2 world, vec2 dx, vec2 dy, int layer, ivec2 size, highp sampler2DArray source) {
  bool panel = layer == transom;
  vec2 p = (panel ? clamp(world,0.,1.) : fract(world))*vec2(size)-.5;
  vec2 spread = (dx*dx+dy*dy)/12.+vec2(.22);
  float shear = (dx.x*dx.y+dy.x*dy.y)/12.;
  vec4 sum = vec4(0.);
  ivec2 base = ivec2(floor(p));
  for (int j=-1; j<=2; ++j) for (int i=-1; i<=2; ++i) {
    ivec2 at = base+ivec2(i,j);
    ivec3 code = ivec3(at & (size-1),layer);
    vec4 texel = panel ? texelFetch(glass,clamp(at,ivec2(0),size-1),0) :
        texelFetch(source,code,0);
    sum += weighted(texel,p-vec2(at),spread,shear);
  }
  return sum.rgb/sum.a;
}

vec3 grain(vec2 world, vec2 dx, vec2 dy, int layer) {
  bool panel = layer == transom;
  ivec2 size = panel ? textureSize(glass,0) : textureSize(finishes,0).xy;
  vec3 mip = panel ? textureGrad(glass,world,dx,dy).rgb :
      textureGrad(finishes,vec3(world,layer),dx,dy).rgb;
  dx *= vec2(size);
  dy *= vec2(size);
  float footprint = max(length(dx),length(dy));
  if (footprint >= 1.65) return mip;
  // Each level integrates the same projected pixel in material space.
  // Crossfade at a footprint of 1–2 fine samples to avoid a visible seam.
  bool fine = (detailed & (1 << layer)) != 0 && footprint < 1.;
  vec3 dye = vec3(0.);
  if (fine) {
    if (footprint < .5) {
      int slot = layer == inlaid.x ? 0 : layer == inlaid.y ? 1 : layer == inlaid.z ? 2 : -1;
      if (slot >= 0) {
        vec3 accent = splats(world,4.*dx,4.*dy,slot,4*size,detail);
        if (footprint <= .25) return accent;
        dye = splats(world,2.*dx,2.*dy,layer,2*size,closeup);
        return mix(accent,dye,smoothstep(.25,.5,footprint));
      }
    }
    dye = splats(world,2.*dx,2.*dy,layer,2*size,closeup);
    if (footprint <= .5) return dye;
  }
  vec3 plain = splats(world,dx,dy,layer,size,finishes);
  plain = mix(plain,mip,smoothstep(.85,1.65,footprint));
  return fine ? mix(dye,plain,smoothstep(.5,1.,footprint)) : plain;
}`;

export const landingFinishes = ["HCPLANK","HCRUNNER","HCDAMASK","HCIRON","ROSEWOOD","HCCOFF"]
  .reduce((set, name) => set | (1 << finishes.indexOf(name)), 0);
const material = `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
uniform vec3 eye;
uniform vec2 quay;
uniform int loaded;
uniform vec2 forward;
uniform vec2 resolution;
uniform sampler2D openings;
uniform highp usampler2D planes;
uniform highp isampler2D faces;
uniform highp isampler2D charts;
uniform sampler2D illumination;
uniform sampler2DArray finishes;
uniform sampler2DArray closeup;
uniform sampler2DArray detail;
uniform ivec3 inlaid;
uniform int detailed;
uniform sampler2D glass;
const int transom = ${transom};
in vec2 uv;
out vec4 color;
${grid}
${weight}

${grain}

vec2 flatCoords(vec3 p, int axis) {
  return axis == 0 ? p.yz : (axis == 1 ? p.xz : p.xy);
}

// The two full grids start at the same corner of the map. Vertical
// charts have independent height and are rotated in the last fifth of
// the atlas. Clamp to texel centres so adjacent walls never share light.
vec3 lighting(vec3 world, int axis, bool overhead) {
  bool district = quay.x > 0.;
  vec2 gridSize = district ? vec2(128.,96.) : extent/16.;
  vec2 size = vec2(textureSize(illumination,0));
  vec2 xy = world.xy-(district ? vec2(-1024.,-768.) : start);
  if (axis == 2) {
    vec2 p = clamp(xy/16.,vec2(.5),gridSize-.5);
    if (overhead) p.x += gridSize.x;
    return textureLod(illumination,p/size,0.).rgb;
  }
  bool negative = eye[axis] < world[axis];
  xy[axis] += negative ? -16. : 16.;
  ivec2 square = ivec2(floor(xy/32.));
  ivec2 bays = ivec2(gridSize*.5);
  if (any(lessThan(square,ivec2(0))) || any(greaterThanEqual(square,bays))) return vec3(.5);
  square += ivec2(axis*bays.x, negative ? bays.y : 0);
  ivec3 ids = texelFetch(faces,square,0).xyz;
  int id = ids.y != 0 && world.z > float(ids.z) ? ids.y : ids.x;
  if (id == 0) return vec3(.5);
  vec4 rect = vec4(texelFetch(charts,ivec2(0,id),0));
  vec4 page = vec4(texelFetch(charts,ivec2(1,id),0));
  vec2 p = ((flatCoords(world,axis)-rect.xy)/rect.zw).yx*page.zw;
  vec2 at = page.xy+clamp(p,vec2(.5),page.zw-.5);
  return textureLod(illumination,at/size,0.).rgb;
}

${gloss}
${reflected}
${gallery}
${pavilionShader}

void main() {
  if (landing) { galleryFinish(); return; }
  if (room > 0 && room <= 5) { pavilionFinish(); return; }
  int code = int(texture(openings, vec2(1.-uv.y,uv.x)).r*255.+.5);
  if (code == 0 || code == 255) discard;
  uvec4 face = texelFetch(planes,ivec2(code,0),0);
  int layer = int(face.x)-1;
  if (layer < 0 || (loaded & (1<<layer)) == 0) discard;
  int axis = min(int(face.y),2);
  // Signed 16-bit intercept, little endian like the Wasm memory.
  float position = float(int(face.z)+256*int(face.w)-(face.w>=128u ? 65536 : 0));
  if (axis < 2) position -= quay[axis];
  vec2 q = (uv-.5)*vec2(2.,1.25);
  q.y += pitch;
  vec2 right = vec2(forward.y,-forward.x);
  vec3 ray = vec3(forward+q.x*right,q.y);
  if (abs(ray[axis]) < 1.e-5) discard;
  float depth = (position-eye[axis])/ray[axis];
  if (depth <= 0.) discard;
  vec3 world = eye+depth*ray;
  vec3 du = vec3(2.*right/resolution.x,0.);
  vec3 dv = vec3(0.,0.,1.25/resolution.y);
  vec3 tilt = ray/ray[axis];
  vec2 dx = flatCoords(depth*(du-tilt*du[axis]),axis);
  vec2 dy = flatCoords(depth*(dv-tilt*dv[axis]),axis);
  vec3 shade = lighting(world,axis,face.y == 3u);
  if (layer == transom) {
    // Three 128-unit wall sections share one continuous picture.
    // Both faces have the same world orientation as a real window.
    vec2 scale = vec2(1./384.,-1./128.);
    vec2 panel = (world.xz-vec2(world.x < 0. ? -512. : 128.,128.))*scale;
    vec3 dye = grain(panel,dx*scale,dy*scale,layer);
    color = vec4(dye*mix(vec3(1.),shade*(255./128.),.36),1.);
    return;
  }
  vec3 dye = grain(flatCoords(world+vec3(quay,0.),axis)/128., dx/128., dy/128., layer);
  vec3 fabric = dye*mix(vec3(1.), shade*(255./128.), .92);
  // Warm walnut on the bonded lift. The floodway across the water
  // has the same fan inlaid in teal. The actual risers and medallion
  // are separate from these grain samples.
  bool lift = quay.x > 0. && axis == 2 && layer == 1 && (position == 6. || position == 12.);
  if (lift) {
    float sheen = dot(fabric,vec3(.51,.37,.12));
    fabric = room == 7 ? vec3(.31,.78,.72)*sheen : fabric*vec3(.78,.68,.55);
  }
  // Keep a little native paint behind the gilt and the skylights.
  float alpha = axis < 2 ? .76 : (face.y == 3u ? .87 : .92);
  if (quay.x > 0. && (axis < 2 || lift)) alpha = .984;
  if (face.y == 2u) {
    fabric = coat(fabric,world.xy,dx,dy,layer);
    fabric = lacquer(fabric,world,dx,dy,layer);
  }
  color = vec4(fabric*alpha,alpha);
}`;

const side = 1024;

function fabrics(gl, bitmap) {
  // Allocate the array once, then retrieve only the finishes visible in
  // MAP01. Missing layers retain their native appearance independently.
  const t = gl.TEXTURE_2D_ARRAY;
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(t, gl.createTexture());
  gl.texStorage3D(t, Math.log2(side)+1, gl.RGBA8, side, side, finishes.length);
  gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const ext = gl.getExtension("EXT_texture_filter_anisotropic");
  if (ext) gl.texParameterf(t,ext.TEXTURE_MAX_ANISOTROPY_EXT,
    Math.min(16,gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  if (gl.getError() !== gl.NO_ERROR) throw Error("Finish array unavailable");
  // A transom is a single, non-repeating 3:1 image. Keep it separate
  // from the square textures and allocate its mip levels on first sight.
  const panel = gl.TEXTURE_2D;
  gl.activeTexture(gl.TEXTURE8);
  gl.bindTexture(panel,gl.createTexture());
  gl.texImage2D(panel,0,gl.RGBA8,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  gl.texParameteri(panel,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(panel,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(panel,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  if (ext) gl.texParameterf(panel,ext.TEXTURE_MAX_ANISOTROPY_EXT,
    Math.min(16,gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  let pending = 0, loaded = 0, ready = 0, failed = 0;
  async function upload(i) {
    const name = i === transom ? "transom" : finishes[i];
    const image = await bitmap(name);
    try {
      if (i === transom) {
        if (image.width !== 2172 || image.height !== 724) throw Error("Wrong triptych dimensions");
        gl.activeTexture(gl.TEXTURE8);
        gl.texImage2D(panel,0,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,image);
        gl.generateMipmap(panel);
      } else {
        if (image.width !== side || image.height !== side) throw Error("Wrong finish dimensions");
        gl.activeTexture(gl.TEXTURE3);
        gl.texSubImage3D(t,0,0,0,i,side,side,1,gl.RGBA,gl.UNSIGNED_BYTE,image);
      }
      if (gl.getError() !== gl.NO_ERROR) throw Error("Cannot load "+name);
      loaded |= 1<<i;
    } finally {
      image.close();
    }
  }
  function prepare(visible) {
    for (let i=0; i<=transom; ++i) {
      if (!((visible & ~pending) & (1<<i))) continue;
      pending |= 1<<i;
      upload(i).catch(e => {
        failed |= 1<<i;
        console.warn("Keeping native paint",e.message);
      });
    }
    // Generate one mip chain even when several requests completed
    // together. The camera stays valid until this changes the layer mask.
    if ((loaded ^ ready) & ~(1<<transom)) {
      gl.activeTexture(gl.TEXTURE3);
      gl.generateMipmap(t);
    }
    ready = loaded;
    return visible & ready;
  }
  function revisit() {
    pending &= ~failed;
    failed = 0;
  }
  return {prepare, revisit};
}

async function lightmap(gl, bitmap, name, columns, rows) {
  const samples = await bitmap(name);
  try {
    const pages = samples.height/rows;
    if (samples.width !== columns || !Number.isInteger(pages) || pages < 3 || pages > 32)
      throw Error("Wrong lighting grid");
    const t = gl.TEXTURE_2D_ARRAY;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(t,texture);
    gl.texStorage3D(t,1,gl.RGBA8,columns,rows,pages);
    gl.texSubImage3D(t,0,0,0,0,columns,rows,pages,gl.RGBA,gl.UNSIGNED_BYTE,samples);
    gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(texture);
      throw Error("Cannot upload the lighting grid");
    }
    return texture;
  } finally {
    samples.close();
  }
}

export async function surfaceGlass(gl, link, bitmap, software) {
  // The private rooms do not depend on the large MAP01 field. A slow
  // download in one room must never put its light on a different set.
  const sheen = floorLights(gl,link,bitmap,software);
  const local = new Map();
  const cloth = fabrics(gl,bitmap);
  const fine = closeups(gl,bitmap,finishes,software);
  function revisit() {
    cloth.revisit();
    fine.revisit();
    sheen.revisit();
    for (const [hall,entry] of local) if (entry === false) local.delete(hall);
  }
  async function open(hall) {
    const charts = hall?.wide && (await import("./quays.js")).quays[hall.key];
    const field = hall
      ? await lightmap(gl,bitmap,hall.key+"-light",hall.width,hall.height)
      : await lightmap(gl,bitmap,"footlights",width,height);
    local.set(hall,{field, charts, walls: charts ? wallTextures(charts) : null});
  }
  function prepare(visible,hall,landing) {
    if (visible) sheen.prepare(landing ? "stairwell" : hall?.key || "promenade");
    const layers = cloth.prepare(visible);
    const entry = local.get(hall);
    // null is in flight. A failed transfer stays false until the next visit.
    if (visible && entry === undefined) {
      local.set(hall,null);
      open(hall).catch(e => {
        local.set(hall,false);
        console.warn("Keeping native paint",e.message);
      });
    }
    return entry ? layers : 0;
  }
  const light = link(gl, harmonics);
  gl.uniform1i(gl.getUniformLocation(light, "field"),2);
  const point = gl.getUniformLocation(light,"eye");
  const floor = link(gl, material);
  const mirror = silver(gl,link,floor,software);
  gl.uniform1i(gl.getUniformLocation(floor,"openings"),1);
  gl.uniform1i(gl.getUniformLocation(floor,"finishes"),3);
  gl.uniform1i(gl.getUniformLocation(floor,"glass"),8);
  gl.uniform1i(gl.getUniformLocation(floor,"illumination"),4);
  gl.uniform1i(gl.getUniformLocation(floor,"varnish"),11);
  const eye = gl.getUniformLocation(floor,"eye");
  const forward = gl.getUniformLocation(floor,"forward");
  const resolution = gl.getUniformLocation(floor,"resolution");
  const loaded = gl.getUniformLocation(floor,"loaded");
  const closeup = gl.getUniformLocation(floor,"closeup");
  const detailed = gl.getUniformLocation(floor,"detailed");
  const detail = gl.getUniformLocation(floor,"detail");
  const inlaid = gl.getUniformLocation(floor,"inlaid");
  const landing = gl.getUniformLocation(floor,"landing");
  const quay = gl.getUniformLocation(floor,"quay");
  const room = gl.getUniformLocation(floor,"room");
  const pitch = gl.getUniformLocation(floor,"pitch");
  const kind = gl.TEXTURE_2D;
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(kind, texture);
  gl.texStorage2D(kind, 1, gl.RGBA8, width,height);
  gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const field = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, field);
  try {
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,kind,texture,0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
      throw Error("Cannot shade the deck");
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  }
  gl.uniform1i(gl.getUniformLocation(floor,"planes"),5);
  gl.activeTexture(gl.TEXTURE5);
  gl.bindTexture(kind,gl.createTexture());
  gl.texStorage2D(kind,1,gl.RGBA8UI,256,1);
  gl.texParameteri(kind,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(kind,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.uniform1i(gl.getUniformLocation(floor,"faces"),6);
  gl.uniform1i(gl.getUniformLocation(floor,"charts"),7);
  function indices(slot,w,h,data) {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0+slot);
    gl.bindTexture(kind,texture);
    gl.texImage2D(kind,0,gl.RGBA16I,w,h,0,gl.RGBA_INTEGER,gl.SHORT,data);
    gl.texParameteri(kind,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(kind,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    return texture;
  }
  function wallTextures(walls) {
    const {faces,charts} = wallCharts(walls);
    const sides = indices(6,walls ? 128 : 2*(right-left),walls ? 96 : height,faces);
    const patches = indices(7,2,charts.length/8,charts);
    if (gl.getError() !== gl.NO_ERROR) throw Error("Cannot upload the wall charts");
    return {sides,patches};
  }
  const deckWalls = wallTextures();
  const last = new Uint8Array(1024);
  function changed(facets,gleam) {
    if (gleam !== lastGleam || sheen.changed()) return true;
    if (!facets) return false;
    for (let i=0; i<last.length; ++i) if (last[i] !== facets[i]) return true;
    return false;
  }
  let x0, y0, h0, lastRegion, lastGleam, lastCart;
  function draw({x,y,h, landing: aboard, hall, gleam, image, horizon = 0}, yaw, layers, facets) {
    if (aboard) h -= 40;
    if (facets && changed(facets,gleam)) {
      gl.activeTexture(gl.TEXTURE5);
      gl.texSubImage2D(kind,0,0,0,256,1,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,facets);
      last.set(facets);
    }
    mirror.draw(x,y,h,image,image?.panels ? barriers : local.get(hall)?.charts,facets,yaw);
    const region = hall || !!aboard;
    // The cloud arrives separately from the lights. It can appear
    // or disappear while the eye and the two lamp maps stay still.
    const cart = !!gleam && mirror.reflectsCart();
    const lightChanged = x !== x0 || y !== y0 || h !== h0 || region !== lastRegion ||
      gleam !== lastGleam || sheen.changed();
    if (cart !== lastCart || lightChanged) {
      lastCart = cart;
      sheen.draw(x,y,h,gleam,cart);
    }
    if (lightChanged) {
      lastRegion = region;
      lastGleam = gleam;
      gl.bindFramebuffer(gl.FRAMEBUFFER, field);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY,local.get(hall).field);
      // The shader reads by absolute texel. Only shade the part that
      // this view can address, including the joint gallery at the seam.
      if (hall) gl.viewport(0,0,hall.width,hall.height);
      else if (aboard) gl.viewport(width-56,0,56,height);
      else gl.viewport(0,0,width-56,height);
      gl.useProgram(light);
      gl.uniform3f(point,x,y,h);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      x0=x; y0=y; h0=h;
    }
    const { width: w, height: v } = gl.canvas;
    gl.viewport(0,0,w,v);
    gl.useProgram(floor);
    mirror.bind();
    gl.uniform1i(landing,aboard ? 1 : 0);
    const walls = local.get(hall)?.walls || deckWalls;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(kind,walls.sides);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(kind,walls.patches);
    gl.uniform2f(quay,hall?.east || 0,hall?.north || 0);
    gl.uniform1i(room,hall?.id || 0);
    gl.uniform1f(pitch,horizon/320);
    gl.uniform1i(loaded,layers);
    const mask = fine.prepare(layers,w);
    gl.uniform1i(detailed,mask);
    fine.bind(closeup,detail,inlaid);
    gl.uniform3f(eye,x,y,h);
    gl.uniform2f(forward,Math.sin(yaw),Math.cos(yaw));
    gl.uniform2f(resolution,w,v);
    gl.drawArrays(gl.TRIANGLES,0,3);
  }
  return {
    prepare, changed, draw, revisit,
    ready: capture => sheen.ready() && (!capture || fine.ready()),
    mirrorChanged: image => fine.changed() || mirror.changed(image),
  };
}

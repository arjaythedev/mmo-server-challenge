// Blood bakes visibility through the same panels as the Retina trace.
// Resolve the narrow reflected peaks independently of the broad SH lobe.
// Each light stamps a Gaussian distribution of surface slopes onto the
// ground around the eye. One map suffices for every bearing at this spot.
const vertex = `#version 300 es
precision highp float;
uniform sampler2D lamps;
uniform vec3 eye;
out vec2 distanceToLamp;
out vec2 shadowUV;
flat out vec4 lamp;
flat out vec3 radiance;
void main() {
  // Eight lamps across. A row of fixed-point positions comes before
  // each 64 by 64 shadow map. Unused places have zero reach.
  ivec2 start = ivec2((gl_InstanceID%8)*64,(gl_InstanceID/8)*65);
  for (int i=0; i<4; ++i) {
    vec3 b = floor(texelFetch(lamps,start+ivec2(i,0),0).rgb*255.+.5);
    lamp[i] = (dot(b.xy,vec2(1.,256.))-(i==3 ? 0. : 32768.))*.25;
    if (i<3) radiance[i] = b.z/48.;
  }
  vec2 corner = vec2(gl_VertexID & 1,gl_VertexID >> 1);
  shadowUV = (vec2(start)+vec2(0.,1.)+64.*corner)/vec2(textureSize(lamps,0));
  distanceToLamp = (1.-2.*corner)*lamp.w;
  gl_Position = vec4((lamp.xy-eye.xy-distanceToLamp)/400.,0.,1.);
}`;

const fragment = `#version 300 es
precision highp float;
uniform sampler2D lamps;
uniform vec3 eye;
in vec2 distanceToLamp;
in vec2 shadowUV;
flat in vec4 lamp;
flat in vec3 radiance;
out vec4 color;
void main() {
  vec2 sampleRG = textureLod(lamps,shadowUV,0.).rg;
  float floorZ = sampleRG.g*255.-128.;
  vec3 l = vec3(distanceToLamp,lamp.z-floorZ);
  float r2 = dot(l,l);
  float edge = 1.-1.035*r2/(lamp.w*lamp.w);
  if (sampleRG.r <= 0. || edge <= 0. || l.z<=0. || floorZ>=eye.z) discard;
  vec3 v = normalize(vec3(eye.xy-lamp.xy+l.xy,eye.z-floorZ));
  // A normal reflecting the source at L toward V bisects the two.
  // Its slope stretches a glint down the boards at grazing incidence.
  vec3 h = v+l*inversesqrt(r2);
  vec2 slope = h.xy/h.z;
  float radius = clamp(.020*lamp.w,2.,11.);
  float spread = .0054 + .25*radius*radius/r2;
  float exponent = -.7213475*dot(slope,slope)/spread;
  // Resolve the lamp core separately from the brushed halo.
  float gleam = 1.52*exp2(exponent*6.) + .58*exp2(exponent) + .18*exp2(.2*exponent);
  float grazing = 1.-v.z;
  float fresnel = .1+.9*grazing*grazing*grazing*grazing*grazing;
  color = vec4(radiance*(2.15*fresnel*gleam*sampleRG.r*edge),0.);
}`;

// The hanging lamps reflect as points. The two brass uprights reach
// the ground, so mirror their profile as a run of flattened Gaussians.
// Project their centres and covariance onto the floor map once per
// eye position. The footprint stretches towards the eye at a low angle.
const posts = `#version 300 es
precision highp float;
uniform vec3 eye;
uniform vec4 rack;
out vec2 delta;
out vec2 shadowUV;
flat out vec4 energy;
void main() {
  bool left = (gl_InstanceID & 1) == 0;
  int i = gl_InstanceID >> 1;
  vec2 track = (left ? -1. : 1.)*vec2(cos(rack.w),sin(rack.w));
  // carrier.py puts the hurricane lamps 51 units from the centre
  // and the brass posts 63 units from it, either side of the aisle.
  vec2 post = rack.xy+63.*track;
  vec2 ray = post-eye.xy;
  float d = length(ray);
  vec2 axis = d>.001 ? ray/d : track;
  float h = max(eye.z-rack.z,.01);
  vec2 centre = post;
  vec2 sigma;
  if (i < 2) {
    // Two contact lobes. Keep the tight one inside the iron rim.
    sigma = i == 0 ? vec2(5.7) : vec2(13.);
    energy = vec4(0.,0.,0.,i == 0 ? .85 : .32);
  } else {
    // Sample the turned foot at two-unit intervals and the straight
    // column at four. The varnish softens the more distant reflection.
    float z = i<10 ? float(2*i-3) : float(18+4*(i-10));
    float r = z<4. ? 5. : z<8. ? 3.65 : z<16. ? 2.55 : 1.6;
    float height = z<16. ? 1. : 2.;
    float t = h/(z+h);
    centre = eye.xy+t*ray;
    float slope = d/(z+h);
    vec2 spread = vec2(r*r, r*r+height*height*slope*slope);
    // Convolve with a Gaussian distribution of surface slopes.
    // Preserve integrated radiance as the reflected image blurs.
    float blur = .13*z;
    sigma = max(vec2(.78), t*sqrt(spread + blur*blur*vec2(1.,1.+slope*slope)));
    float weight = t*t*sqrt(spread.x*spread.y)/(sigma.x*sigma.y);
    float grazing = 1. - inversesqrt(1.+slope*slope);
    vec3 tint = z<4. ? vec3(.064,.046,.025) : vec3(.56,.29,.086);
    energy = vec4(tint*(.21+.79*grazing*grazing)*weight,0.);
  }
  if (eye.z <= rack.z) energy = vec4(0.);
  vec2 corner = vec2(gl_VertexID & 1,gl_VertexID >> 1);
  delta = (corner-.5)*7.;
  vec2 p = centre + mat2(vec2(axis.y,-axis.x),axis)*(delta*sigma);
  vec2 lamp = rack.xy + 51.*track;
  // Stay inside this lamp's tile on distant grazing reflections.
  vec2 st = clamp(.5+(p-lamp)/700.,.5/64.,63.5/64.);
  shadowUV = (vec2(left ? 0. : 256.,1.)+st*64.)/vec2(320.,65.);
  gl_Position = vec4((p-eye.xy)/400.,0.,1.);
}`;

const reflection = `#version 300 es
precision highp float;
uniform sampler2D lamps;
in vec2 delta;
in vec2 shadowUV;
flat in vec4 energy;
out vec4 color;
void main() {
  float visibility = textureLod(lamps,shadowUV,0.).r;
  color = energy*(visibility*exp(-.5*dot(delta,delta)));
}`;

// In the final pass only varnished surfaces pick up the reflection. The
// two world-space derivatives account for minification at grazing angles.
export const gloss = `
uniform sampler2D varnish;
vec3 coat(vec3 paint, vec2 p, vec2 dx, vec2 dy, int layer) {
  if (layer>2 && layer!=5) return paint;
  vec2 d = (p-eye.xy)/800.;
  vec4 peak = textureGrad(varnish,d+.5,dx/800.,dy/800.);
  float strength = layer==0 ? .46 : layer==1 ? .62 : layer==2 ? .84 : .45;
  float grain = clamp(dot(paint,vec3(.71,1.8,.55)),.04,1.);
  vec3 base = paint*paint;
  float edge = 1. - smoothstep(.396,.48,max(abs(d.x),abs(d.y)));
  vec3 lit = base + max(vec3(0.),1.-base)*peak.rgb*(edge*strength*grain);
  return sqrt(lit*(1.-.83*edge*peak.a));
}`;

// The finish shader still samples unit 11 when the optional pass can't
// start. Keep that sampler complete and the native and SH layers intact.
export function floorLights(gl, link, bitmap, software) {
  try {
    return reflections(gl,link,bitmap,software);
  } catch (e) {
    if (gl.isContextLost()) throw e;
    console.warn("Keeping the broad reflections",e.message);
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,1,1);
    return { prepare() {}, draw() {}, revisit() {}, changed: () => false, ready: () => true };
  }
}

function reflections(gl, link, bitmap, software) {
  // Link both while the floor loads. No shader compilation on arrival.
  const brass = link(gl,reflection,posts);
  gl.uniform1i(gl.getUniformLocation(brass,"lamps"),10);
  const viewer = gl.getUniformLocation(brass,"eye");
  const rack = gl.getUniformLocation(brass,"rack");
  const program = link(gl,fragment,vertex);
  const eye = gl.getUniformLocation(program,"eye");
  gl.uniform1i(gl.getUniformLocation(program,"lamps"),10);
  const t = gl.TEXTURE_2D;
  const sheen = gl.createTexture();
  gl.activeTexture(gl.TEXTURE11);
  gl.bindTexture(t,sheen);
  const side = software ? 144 : 640;
  gl.texStorage2D(t,1+Math.floor(Math.log2(side)),gl.RGBA8,side,side);
  gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(t,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(t,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  const target = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,target);
  try {
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,t,sheen,0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
      throw Error("Cannot reflect the fixtures");
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  }
  const sheets = new Map();
  let key, previous;
  async function load(id) {
    const image = await bitmap(id+"-gleam");
    try {
      if (image.width !== 512 || image.height % 65 || image.height>65*64)
        throw Error("Invalid shadow atlas");
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(t,texture);
      gl.texImage2D(t,0,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,image);
      gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(t,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(t,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      if (gl.getError() !== gl.NO_ERROR) {
        gl.deleteTexture(texture);
        throw Error("Cannot upload shadow atlas");
      }
      sheets.set(id,{texture, count: image.height/65*8});
    } finally { image.close(); }
  }
  function revisit() {
    for (const [id,sheet] of sheets) if (sheet === false) sheets.delete(id);
  }
  function prepare(id) {
    key = id;
    if (sheets.has(id)) return;
    sheets.set(id,null);
    load(id).catch(e => {
      sheets.set(id,false);
      console.warn("Keeping the broad reflections",e.message);
    });
  }
  let mobile, uploaded;
  function draw(x,y,h,gleam,contactsOnly) {
    const page = sheets.get(key);
    previous = page;
    gl.bindFramebuffer(gl.FRAMEBUFFER,target);
    gl.viewport(0,0,side,side);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (page || gleam) {
      gl.useProgram(program);
      gl.uniform3f(eye,x,y,h);
      gl.activeTexture(gl.TEXTURE10);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE);
      if (page) {
        gl.bindTexture(t,page.texture);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,page.count);
      }
      if (gleam) {
        mobile ??= gl.createTexture();
        gl.bindTexture(t,mobile);
        if (gleam !== uploaded) {
          gl.texImage2D(t,0,gl.RGBA8,320,65,0,gl.RGBA,gl.UNSIGNED_BYTE,gleam.atlas);
          gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
          gl.texParameteri(t,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
          gl.texParameteri(t,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
          uploaded = gleam;
        }
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,5);
        gl.useProgram(brass);
        const stop = gleam.stop;
        gl.uniform3f(viewer,x,y,h);
        gl.uniform4f(rack,stop.x,stop.y,stop.h,stop.yaw);
        // Keep the contact shadows. The extra 33 samples per shaft
        // stand in for a cart whose full reflection is unavailable.
        const samples = contactsOnly ? 2 : 2+8+25;
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,2*samples);
      }
      gl.disable(gl.BLEND);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.activeTexture(gl.TEXTURE11);
    gl.generateMipmap(t);
  }
  return { prepare, draw, revisit, changed: () => previous !== sheets.get(key),
    ready: () => sheets.get(key) !== null };
}

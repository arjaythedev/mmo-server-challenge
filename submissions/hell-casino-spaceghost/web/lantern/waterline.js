import { hideLayer } from "./idle.js";
import { cylinder, openView } from "./cyclorama.js";
import { pavilions } from "./pavilions.js";
import { planes, slope, along, swell, tide, modelScale, stern } from "./mooring.js";
import { crossing, drift } from "./bandstand.js";
import { weight } from "./ellipse.js";
import { landingFinishes, surfaceGlass } from "./marquetry.js";

// The distant shore has no measurable parallax. Its Gaussians live on
// a cylinder centred on the viewer. Analytically invert the projection
// at each ray, so even the last splat across the seam has neighbours.
// A WebGL2 background can sit behind either WebGPU or WebGL deck glass.
const vertex = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(2.*uv - 1., 0., 1.);
}`;

// Wave vectors in radians per map unit and amplitudes in map units.
// Crossing swells stretch the reflected lights. Shorter waves break the
// streaks up in the foreground. Evaluate a group of four at a time.
const waves = [
  [0.018, 0.025, 1.72],
  [-0.012, 0.029, 1.15],
  [0.044, 0.045, 0.8],
  [-0.008, 0.078, 0.69],
  [0.068, -0.022, 0.62],
  [-0.047, 0.098, 0.4],
  [-0.028, 0.136, 0.25],
  [-0.066, 0.169, 0.21],
  [0.015, 0.245, 0.145],
  [0.018, 0.331, 0.097],
  [0.168, 0.243, 0.075],
  [0.116, -0.408, 0.057],
];
function spectrum(index) {
  return Array.from({length: waves.length/4}, (_,i) =>
    "vec4("+waves.slice(4*i,4*i+4).map(w=>w[index]).join(",")+")").join(", ");
}
const moonBearing = 2*Math.PI*619/4096 + Math.PI/20;
const fragment = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D shore;
uniform highp sampler2DArray wake;
uniform sampler2D openings;
uniform float heading;
uniform float pitch;
in vec2 uv;
out vec4 color;
${weight}

// East, north and elevation. This is the centre of the same lunar disc
// used by the Retina bake in moonlight.py, converted to map coordinates.
const vec3 moon = vec3(.80657,.40382,.43171);
uniform int salon;
uniform vec4 theatre; // east, north, height and pavilion half-width
uniform vec4 viewer; // x, y, eye above water, projected pixel width
uniform vec4 phase[${waves.length/4}];
uniform vec4 vessel; // surge in x, heave, cos pitch, sin pitch
uniform vec4 stair; // east, north, height above the crest, on the landing

// Intersect the view ray with the water plane. The travelling waves
// perturb the distribution of surface normals, never the shore image.
// Mirror the view about the wave normal, then intersect the reflected
// ray with each depth slice of the steamer. The texture is linear-premultiplied
// under the sRGB transfer function. Integrate mip levels across the ray
// footprint at grazing angles to keep the far windows from flickering.
vec3 lanterns(vec3 water, vec2 hit, vec3 incident, vec2 slope, float pixel) {
  vec3 r = reflect(incident, normalize(vec3(-slope,1.)));
  const float rake = ${slope};
  const float along = ${along};
  float facing = r.y - rake*r.x;
  if (facing <= .001) return water;
  const vec4 depths = vec4(${planes.map(d=>d.toFixed(1))});
  float gap = 1816. + (hit.x-55.)*rake-hit.y;
  vec4 ship = vec4(0.);
  float shadow = 0.;
  // Intersect each layer front to back. Undo the motion along the
  // inclined hull, measured from the pivot in its waterline plane.
  for (int i=0; i<4; ++i) {
    float distance = (gap+depths[i])/facing;
    if (distance <= 0.) continue;
    vec2 q = vec2(hit.x-55.,0.) + distance*r.xz - vessel.xy;
    float pivot = rake*along*depths[i];
    q.x = q.x/along + pivot;
    vec2 p = vessel.z*q + vessel.w*vec2(q.y,-q.x);
    p.x = (p.x-pivot)*along;
    p += vec2(1152.,32.);
    if (p.x < 0. || p.x >= 2304. || p.y < 0. || p.y >= 768.) continue;
    float lod = log2(max(1.6 + distance*.009, pixel));
    vec4 layer = textureLod(wake,vec3(p/vec2(2304.,768.),float(i)),lod);
    layer *= 1.-ship.a;
    ship += layer;
    shadow += layer.a * exp(-max(0.,p.y-32.)/450.);
  }
  float fresnel = .12 + .88*pow(1.-clamp(r.z,0.,1.),5.);
  vec3 diffuse = water*water*(1.-.64*shadow);
  return sqrt(diffuse + (fresnel*vec3(.84,.79,.73))*ship.rgb);
}

// Symmetric slope covariance packed as xx, xy, yy.
vec3 outerSlope(vec2 v) { return v.xxy * v.xyy; }

// Convolve exp(-k |d|^2) with the pixel's Gaussian slope distribution.
// The determinant keeps the total light constant as the spot widens.
float sheen(vec2 d, vec3 sigma, float k) {
  vec3 m = vec3(1.,0.,1.) + 2.*k*sigma;
  float inv = 1./(m.x*m.z - m.y*m.y);
  float r = dot(m.zx,d*d) - 2.*m.y*d.x*d.y;
  return sqrt(inv)*exp(-k*r*inv);
}

vec2 wavesAt(vec2 hit, vec2 right, vec2 dir, vec2 span, bool lunar, out vec3 sigma) {
  // Integrate each sinusoid over the projected pixel footprint. At
  // grazing angles an unfiltered wave can cross many crests per pixel.
  const int groups = ${waves.length/4};
  const vec4 kx[groups] = vec4[](${spectrum(0)});
  const vec4 ky[groups] = vec4[](${spectrum(1)});
  const vec4 height[groups] = vec4[](${spectrum(2)});
  vec2 gradient = vec2(0.);
  vec2 slopeX = vec2(0.), slopeY = vec2(0.);
  vec3 residual = vec3(0.);
  for (int i=0; i<groups; ++i) {
    vec4 dx = (right.x*kx[i]+right.y*ky[i])*span.x;
    vec4 dy = (dir.x*kx[i]+dir.y*ky[i])*span.y;
    vec4 spread = (dx*dx+dy*dy)/12.;
    vec4 phaseAtHit = hit.x*kx[i]+hit.y*ky[i]-phase[i];
    vec4 filterWidth = exp(-.5*spread);
    vec4 a = filterWidth*cos(phaseAtHit)*height[i];
    gradient += vec2(dot(kx[i],a),dot(ky[i],a));
    if (lunar) {
      // The waves share a footprint. Sum the derivatives before taking
      // their covariance so crossing crests can reinforce or cancel.
      vec4 d = filterWidth*sin(phaseAtHit)*height[i];
      slopeX += vec2(dot(kx[i],d*dx),dot(ky[i],d*dx));
      slopeY += vec2(dot(kx[i],d*dy),dot(ky[i],d*dy));
      // Keep the rest of each sinusoid's variance independently. Even
      // when its mean and derivatives vanish it still scatters light.
      vec4 lost = 1.-filterWidth*filterWidth;
      vec4 tail = lost*height[i];
      vec4 rest = max(vec4(0.), .5*tail*tail + (lost-spread)*d*d);
      residual += vec3(dot(kx[i]*kx[i],rest),dot(kx[i]*ky[i],rest),dot(ky[i]*ky[i],rest));
    }
  }
  sigma = residual + (outerSlope(slopeX)+outerSlope(slopeY))/12.;
  return gradient;
}

vec3 glints(vec3 bank, vec2 ray, float row) {
  bool boat = stair.w > 1.5;
  bool model = salon >= 1 && salon <= 3;
  if (model && (!boat || ray.y >= -.0001)) return bank;
  if (row < 494. || (!boat && viewer.z <= 0.)) return bank;
  vec2 f = vec2(sin(heading),cos(heading));
  if (model) f = -f;
  vec2 right = vec2(f.y,-f.x);
  vec2 dir = f + ray.x*right;
  vec3 v = normalize(vec3(dir,ray.y));
  vec3 h = normalize(moon-v);
  bool lunar = !model && viewer.z > 0. && h.z >= .82;
  if (!boat && !lunar) return bank;

  float reach = (boat ? stair.z + 136. : viewer.z)/-ray.y;
  vec2 origin = boat ? stair.xy : viewer.xy;
  // Near the horizon the pixel can span many crests along its length.
  // Split that axis into seven equal slices, easing them apart while
  // preserving variance. The seven centres contribute 4*offset^2 to
  // the pixel's variance of 1/12 along that axis.
  float width = viewer.w*reach;
  float offset = lunar ? smoothstep(4.,12.,width*length(dir)/-ray.y)/7. : 0.;
  float scale = sqrt(1. - 48.*offset*offset);
  int radius = offset > 0. ? 3 : 0;
  float weight = 1./float(2*radius+1);
  vec2 gradient = vec2(0.);
  float strength = 0.;
  for (int j=-radius; j<=radius; ++j) {
    float y = ray.y + float(j)*offset*viewer.w;
    float reachAtY = reach*(ray.y/y);
    vec2 span = viewer.w*reachAtY*vec2(1.,scale/-y);
    vec3 sigma;
    vec2 slope = wavesAt(origin+reachAtY*dir, right, dir, span, lunar, sigma);
    gradient += weight*slope;
    if (lunar) {
      // Two reflection lobes about the half vector in the tangent plane.
      vec3 halfRay = moon - normalize(vec3(dir,y));
      vec2 d = halfRay.xy/halfRay.z + slope;
      strength += weight*(.72*sheen(d,sigma,142.) + .155*sheen(d,sigma,43.));
    }
  }
  if (boat) {
    vec3 incidence = v;
    // At the Moonlight rail, convert the reflected ray into the
    // packet's east-facing frame. Keep the moon and waves in MAP01.
    if (stair.w > 2.5) {
      incidence.xy = vec2(-v.y, v.x);
      dir = vec2(-dir.y, dir.x);
      gradient = vec2(-gradient.y, gradient.x);
    }
    bank = lanterns(bank, origin+reach*dir, incidence, gradient*.49, width);
  }
  if (!lunar) return bank;
  float fade = smoothstep(494.,520.,row);
  return bank + (1.-bank)*vec3(1.,.83,.54)*strength*fade;
}


${cylinder}
void main() {
  const float radius = 4096. / 6.28318530718;
  vec2 ray = (uv - .5)*vec2(2., 1.25);
  ray.y += pitch;
  if (theatre.w != 0.) { color = vec4(vista(ray),1.); return; }
  float y = 484. - ray.y*radius*inversesqrt(1. + ray.x*ray.x);
  // Foreshorten the near ripples beyond the lip of the gunwale.
  if (y > 628.) y = 724. - 96.*exp((628. - y)/96.);
  vec2 p = vec2(radius*(heading + atan(ray.x) - .15707963268), y);
  vec2 dx = dFdx(p), dy = dFdy(p);
  // Doom emits one column at a time, top to bottom. The nearest mask
  // sample is authoritative even on a one-pixel gap between posts.
  if (texture(openings, vec2(1.-uv.y, uv.x)).r < .999) discard;
  if (stair.w > 0.) {
    // Leave the wheelhouse visible through the 448-unit opening at
    // the foot of the warm stair. All other holes look out to sea.
    vec2 f = vec2(sin(heading),cos(heading));
    vec2 dir = f + ray.x*vec2(f.y,-f.x);
    if (dir.y < 0.) {
      float t = (-576. - stair.y)/dir.y;
      float h = stair.z + ray.y*t;
      if (abs(stair.x + dir.x*t) < 224. && h > -42. && h < 182.) discard;
    }
  }
  vec3 bank = landscape(shore,p,dx,dy,true);
  color = vec4(glints(bank, ray, y),1.);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw Error(gl.getShaderInfoLog(shader));
  return shader;
}

function link(gl, source, corners = vertex) {
  const program = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER,corners], [gl.FRAGMENT_SHADER,source]]) {
    const shader = compile(gl,type,src);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  return program;
}

async function bitmap(name, signal) {
  const response = await fetch(new URL("./"+name+".webp", import.meta.url), { signal });
  if (!response.ok) throw Error("No "+name+" splats");
  // Most alpha channels are data. The wake is premultiplied in linear light.
  return createImageBitmap(await response.blob(),
    { premultiplyAlpha: "none", colorSpaceConversion: "none" });
}

async function openShore(gl) {
  const bank = await bitmap("waterline");
  try {
    if (bank.width !== 4096 || bank.height !== 724) throw Error("Invalid shore dimensions");
    const program = link(gl, fragment);
    const heading = gl.getUniformLocation(program,"heading");
    const t = gl.TEXTURE_2D;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(t, gl.createTexture());
    gl.texParameteri(t, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(t, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bank);
    gl.generateMipmap(t);
    gl.uniform1i(gl.getUniformLocation(program,"openings"),1);
    if (gl.getError() !== gl.NO_ERROR) throw Error("Could not upload the river");
    const viewer = gl.getUniformLocation(program,"viewer");
    const phase = gl.getUniformLocation(program,"phase[0]");
    const pitch = gl.getUniformLocation(program,"pitch");
    const stair = gl.getUniformLocation(program,"stair");
    // Deep-water dispersion, g = 245 map units per second squared.
    // Reduce the phase in double precision even on a long-running page.
    const omega = waves.map(([x,y]) => Math.sqrt(245*Math.hypot(x,y)));
    const cycle = new Float32Array(waves.length);
    gl.uniform1i(gl.getUniformLocation(program,"wake"),9);
    const vessel = gl.getUniformLocation(program,"vessel");
    const panorama = gl.getUniformLocation(program,"viewPaint");
    const salon = gl.getUniformLocation(program,"salon");
    const theatre = gl.getUniformLocation(program,"theatre");
    return (angle, eye, seconds, reflection, beat, image) => {
      gl.useProgram(program);
      const hall = eye?.hall;
      gl.uniform1i(salon,hall?.vista ? hall.id : 0);
      if (hall?.vista) {
        gl.uniform4f(theatre,eye.x,eye.y,eye.h,hall.halfWidth);
      } else gl.uniform4f(theatre,0,0,0,0);
      if (image) {
        gl.activeTexture(gl.TEXTURE12);
        gl.bindTexture(gl.TEXTURE_2D,image);
      }
      gl.uniform1i(panorama,image ? 12 : 0);
      gl.uniform1f(heading, angle);
      gl.uniform1f(pitch,(eye?.horizon || 0)/320);
      if (reflection) {
        const {surge, heave, pitch: tilt} = swell(beat);
        gl.uniform4f(vessel,surge,heave,Math.cos(tilt),Math.sin(tilt));
      }
      if (eye?.landing) gl.uniform4f(stair,eye.x,eye.y,eye.h-40,reflection ? 2 : 1);
      else if (eye?.crossing && reflection) {
        gl.uniform4f(stair,55+crossing.y-drift(beat)-eye.y,1816+eye.x-crossing.x,eye.h-40,3);
      } else if (image && reflection) {
        // Move the observer into the scale model, including its half turn.
        gl.uniform4f(stair,(stern.x-eye.x)/modelScale,(stern.y-eye.y)/modelScale,(eye.h-stern.h)/modelScale,2);
      } else gl.uniform4f(stair,0,0,0,0);
      if (eye && seconds != null) {
        // The water sector in palace.py is 96 units below the main deck.
        gl.uniform4f(viewer, eye.x, eye.y, eye.h+(hall?.id === 5 ? 19 : 96), 2/gl.drawingBufferWidth);
        for (let i = 0; i < waves.length; ++i) cycle[i] = (omega[i]*seconds)%(2*Math.PI);
      } else {
        gl.uniform4f(viewer,0,0,0,2/gl.drawingBufferWidth);
        cycle.fill(0);
      }
      gl.uniform4fv(phase,cycle);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  } finally {
    bank.close();
  }
}

async function openWake(gl) {
  const image = await bitmap("wake");
  try {
    if (image.width !== 2304 || image.height !== 768*planes.length)
      throw Error("Invalid reflection dimensions");
    const t = gl.TEXTURE_2D_ARRAY;
    gl.activeTexture(gl.TEXTURE9);
    gl.texParameteri(t,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(t,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage3D(t,0,gl.SRGB8_ALPHA8,2304,768,planes.length,0,gl.RGBA,gl.UNSIGNED_BYTE,image);
    gl.generateMipmap(t);
    if (gl.getError() !== gl.NO_ERROR) throw Error("Could not upload the reflected lights");
    return true;
  } finally {
    image.close();
  }
}

// The mask is stored in columns. Skip idle repaints for a skylight,
// a distant gap, or a room where even the horizon is above the sill.
function waterVisible(mask, horizon = 0) {
  let count = 0;
  for (let x=0; x<640; x+=5) {
    for (let y=211+horizon; y<400; y+=8)
      if (mask[x*400+y] === 255 && ++count >= 12) return true;
  }
  return false;
}

function view(capture) {
  const canvas = document.createElement("canvas");
  canvas.className = "waterline";
  canvas.setAttribute("aria-hidden","true");
  canvas.hidden = true;
  const gl = canvas.getContext("webgl2", { alpha: true, depth: false, antialias: false });
  if (!gl) throw Error("WebGL2 unavailable");
  const t = gl.TEXTURE_2D;
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(t, gl.createTexture());
  gl.texStorage2D(t, 1, gl.R8, 400, 640);
  gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(t, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  // Keep the sampler complete before the first visit to the landing.
  gl.activeTexture(gl.TEXTURE9);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY,gl.createTexture());
  gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.SRGB8_ALPHA8,1,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const software = info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  const last = new Uint32Array(400*640/4);
  let yaw, x, y, h, room, tilt, painted, refineAfter, water, nextWave;
  function draw(mask, angle, pixels, shore, floor, camera, visible, facets, seconds, reflection, image) {
    const words = new Uint32Array(mask.buffer, mask.byteOffset, last.length);
    let i = 0;
    while (i < last.length && words[i] === last[i]) ++i;
    if (shore && (i < last.length || !(painted & 1) || tilt !== camera?.horizon))
      water = waterVisible(mask,camera?.horizon);
    const running = shore && water && camera && seconds != null && (capture || !software)
      && (image ? (reflection && Math.cos(angle)<.24) :
          (camera.crossing || Math.cos(angle-moonBearing) > 0 || (reflection && Math.cos(angle) > -.24)));
    const layers = (shore ? 1 : 0) | (running ? 2 : 0) | (visible << 4) | (camera?.landing ? 4 : 0) | (reflection ? 8 : 0);
    // Straight travel may change the floor even when the same material
    // covers the whole view. Orientation alone suffices for the distant bank.
    const moved = room !== camera?.hall || tilt !== camera?.horizon ||
      yaw !== angle || i < last.length || painted !== layers ||
      ((floor || running || camera?.landing || camera?.hall?.vista) && (Math.abs(camera.x-x) > .001 || Math.abs(camera.y-y) > .001 || camera.h !== h)) ||
      (floor && floor.changed(facets,camera.gleam));
    const now = performance.now();
    if (moved) refineAfter = now + 350;
    const target = !capture && !software && now >= refineAfter ? 2*pixels : pixels;
    const width = Math.min(software ? 960 : 4096, Math.max(640,Math.ceil(target/16)*16));
    // A recorded frame is consumed synchronously. The next read may
    // happen after presentation and must not see an empty swap buffer.
    // A moving needle invalidates the reflected view without resetting
    // the still-camera supersampling timer or the lamp maps.
    if (!capture && !moved && canvas.width === width && (!running || now < nextWave) &&
        !(floor && floor.mirrorChanged(camera.image))) return;
    nextWave = now + 1000/30;
    if (i < last.length) {
      last.set(words);
      gl.activeTexture(gl.TEXTURE1);
      gl.texSubImage2D(t, 0, 0, 0, 400, 640, gl.RED, gl.UNSIGNED_BYTE, mask);
    }
    if (canvas.width !== width) {
      canvas.width = width;
      canvas.height = width*5/8;
    }
    yaw = angle;
    room = camera?.hall;
    tilt = camera?.horizon;
    painted = layers;
    gl.viewport(0,0,canvas.width,canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (camera) ({x,y,h} = camera);
    if (shore) shore(angle,camera,running ? seconds : null,reflection,
      reflection && tide(seconds,camera?.crossing ? angle-Math.PI/2 : image ? angle+Math.PI : angle,capture,software),image);
    if (floor) floor.draw(camera,angle,visible,facets);
  }
  return {canvas,gl,draw,software};
}

// The river and deck share a column-major mask. Keep the native paint for
// either layer until its own data is ready. No transfer on the menu.
export function waterline({capture = false} = {}) {
  let surface, shore, floor, wake, lastRoom, approaching = false, failed = false;
  const views = new Map();
  // A frame can request the table AND draw the promenade while the
  // table loads. Count a visit by the requested destination. Only drop
  // failed entries on a change. Pending and decoded resources survive.
  function visit(key) {
    if (key === lastRoom) return;
    lastRoom = key;
    if (shore === false) shore = undefined;
    if (wake === false) wake = undefined;
    for (const [hall,view] of views) if (view === false) views.delete(hall);
    floor?.revisit();
  }
  function picture(hall) {
    if (!hall?.vista || hall.ring) return;
    if (!views.has(hall)) {
      views.set(hall,null);
      openView(surface.gl,bitmap,hall.vista).then(t => views.set(hall,t))
        .catch(e => {
          views.set(hall,false);
          console.warn("Keeping the deck outside "+hall.key,e.message);
        });
    }
    return views.get(hall);
  }
  let requested = false, fitting = false, ready = false, ports;
  function hide() {
    if (surface) hideLayer(surface.canvas);
  }
  function fallback(e) {
    hide();
    surface?.canvas.remove();
    failed = true;
    console.warn("Keeping the painted deck", e.message || e.type);
  }
  function prepare(materials, landing, rear, sky = true) {
    if (!surface) {
      surface = view(capture);
      surface.canvas.addEventListener("webglcontextlost",fallback,{once:true});
    }
    const {gl} = surface;
    if (gl.isContextLost()) throw Error("Deck surface context lost");
    if (sky && requested && shore === undefined) {
      shore = null;
      openShore(gl).then(pass => { shore=pass; })
        .catch(e => { shore=false; console.warn("Keeping the painted sky",e.message); });
    }
    if ((landing || rear) && wake === undefined) {
      wake = null;
      openWake(gl).then(pass => { wake=pass; })
        .catch(e => { wake=false; console.warn("Keeping the quiet water",e.message); });
    }
    if (materials && !fitting) {
      fitting = true;
      surfaceGlass(gl,link,bitmap,surface.software).then(pass => {
        floor=pass;
        if (landing) floor.prepare(landingFinishes,undefined,true);
      })
        .catch(e => console.warn("Keeping the painted surfaces",e.message));
    }
  }
  // The dedicated clouds let their ground and vault show through. Warm
  // those layers with the clouds, keeping the native deck until both work.
  function approach(key = "lantern") {
    if (failed) return false;
    try {
      requested = true;
      const hall = pavilions.get(key);
      approaching = true;
      visit(key);
      if (hall?.vista) {
        prepare(true,false);
        const img = picture(hall);
        const layers = floor?.prepare(hall.layers,hall);
        return !!(shore && (hall.ring || img) && layers === hall.layers);
      }
      prepare(true,true);
      return !!(shore && floor && floor.prepare(landingFinishes,undefined,true) === landingFinishes);
    } catch (e) {
      fallback(e);
      return false;
    }
  }
  function draw(anchor, mask, yaw, pixels, { camera, facets, sky = true, finishes = 0, seconds, fade = 1 } = {}) {
    ready = false;
    const hall = camera?.hall;
    if (!approaching) visit(camera?.landing ? "lantern" : hall?.key || "promenade");
    approaching = false;
    if (camera?.landing || (hall && !hall.wide)) {
      ports ??= new Uint8Array(640*400).fill(255);
      mask = ports;
      finishes = hall ? hall.layers : landingFinishes;
    }
    if (!mask || failed) { hide(); return false; }
    try {
      if (sky && !requested) {
        // Avoid loading a panorama for a few distant pinholes.
        let count = 0;
        for (let i=0; i<mask.length; i+=32) if (mask[i] === 255 && ++count >= 80) break;
        if (count >= 80 || capture) requested = true;
      }
      const materials = camera && (facets || camera.landing || hall);
      if (!surface && !requested && !materials) return false;
      const rear = sky && hall?.vista && !hall.ring && Math.cos(yaw)<.44;
      const vessel = camera?.landing || camera?.crossing || rear;
      prepare(materials, camera?.landing, rear || camera?.crossing, sky);
      const {canvas} = surface;
      const visible = materials && floor ? floor.prepare(finishes,hall,camera.landing) : 0;
      const image = sky && picture(hall);
      const river = sky && (image || !hall?.vista || hall.ring) && shore;
      const boards = visible && floor;
      if (!river && !boards) { hide(); return false; }
      if (canvas.nextElementSibling !== anchor) anchor.before(canvas);
      surface.draw(mask,yaw,pixels,river,boards,camera,visible,facets,seconds,vessel && wake,image);
      if (canvas.style.opacity !== String(fade)) canvas.style.opacity = String(fade);
      canvas.hidden = false;
      ready = (!sky || !requested || !!river) && visible === finishes &&
        (!boards || floor.ready(capture)) && (!vessel || wake !== null);
      return !!river;
    } catch (e) {
      fallback(e);
      return false;
    }
  }
  return { draw, hide, approach, ready: () => ready };
}

// The same ray hits the same wave on both sides of the seam.
export function stairCamera(x,y,h) {
  return { x, y: y - (y > 0 ? 3744 : -3744), h, landing: true };
}

export function pavilionCamera(key,x,y,h,horizon = 0) {
  const hall = pavilions.get(key);
  return hall && { x,y,h,horizon,hall };
}

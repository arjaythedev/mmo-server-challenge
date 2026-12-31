// The table paintings and the river use the same EWA filter. The alpha
// channel stores each Gaussian's axes, including on the darker bank.
export const cylinder = `
// A seat at the table moves relative to the far bank. Intersect the
// actual viewing ray with its cylinder, then project the pixel footprint
// onto the tangent plane. Never differentiate a wrapped longitude.
uniform sampler2D viewPaint;

vec3 landscape(sampler2D field, vec2 p, vec2 dx, vec2 dy, bool repeatX) {
  vec2 size = vec2(textureSize(field,0));
  // Continue the sky and water in the steepest views beyond the eaves.
  // The compression and its derivative meet the painting at unit slope.
  float border = min(p.y,724.-p.y);
  if (theatre.w > 0. && border < 72.) {
    float s = exp((border-72.)/72.);
    p.y = p.y < 72. ? 72.*s : 724.-72.*s;
    dx.y *= s;
    dy.y *= s;
  }
  float footprint = max(length(dx),length(dy));
  vec3 mip = textureGrad(field,p/size,dx/size,dy/size).rgb;
  if (footprint >= 1.5) return mip;
  vec2 spread = (dx*dx+dy*dy)/12. + vec2(.22);
  float shear = (dx.x*dx.y+dy.x*dy.y)/12.;
  vec4 sum = vec4(0.);
  p -= .5;
  ivec2 base = ivec2(floor(p));
  for (int j=-1; j<=2; ++j) for (int i=-1; i<=2; ++i) {
    ivec2 at = base + ivec2(i,j);
    vec2 d = p - vec2(at);
    at.x = repeatX ? (at.x & 4095) : clamp(at.x,0,2171);
    at.y = clamp(at.y,0,723);
    sum += weighted(texelFetch(field,at,0),d,spread,shear);
  }
  return mix(sum.rgb/sum.a,mip,smoothstep(.85,1.5,footprint));
}

vec3 vista(vec2 ray) {
  bool ring = salon == 5;
  vec2 f = vec2(sin(heading),cos(heading));
  vec2 side = vec2(f.y,-f.x);
  vec2 dir = f + ray.x*side;
  vec2 eye = theatre.xy;
  // No glass behind the boards or the pavilion roof is visible.
  if (ray.y < -.0001 || (!ring && ray.y > .0001)) {
    float h = ray.y < 0. ? (ring ? .14 : 0.) : 164.;
    vec2 p = eye + dir*((h-theatre.z)/ray.y);
    if (abs(p.x) < theatre.w-.01 &&
        (ring ? abs(p.y)<105.99 : (p.y> -263.99 && p.y<227.99))) discard;
  }
  const float scale = 4096./6.28318530718;
  float radius = ring ? 800. : 550.;
  float a = dot(dir,dir), b = dot(eye,dir);
  float r = sqrt(b*b+a*(radius*radius-dot(eye,eye)));
  float t = (r-b)/a;
  vec2 point = eye+t*dir;
  float height = theatre.z+t*ray.y;
  float u = scale*atan(point.x,point.y);
  float dt = -t*dot(point,side)*viewer.w/r;
  vec2 stepX = side*t*viewer.w + dir*dt;
  float du = scale*dot(stepX,vec2(point.y,-point.x))/(radius*radius);
  float pitchY = ring ? scale/radius : 724./(384.*1.16);
  vec2 dx = vec2(du,-pitchY*ray.y*dt), dy = vec2(0.,-pitchY*t*viewer.w);
  if (ring) {
    float row = 484.-height*pitchY;
    vec3 bank = landscape(shore,vec2(u-102.4,row),dx,dy,true);
    return .69*glints(bank,ray,row);
  }
  // 2,048 angular samples plus 62 columns at either end match the
  // western bank on the way back to the saloon.
  float join = smoothstep(962.,1086.,abs(u));
  vec3 front = vec3(0.), back = vec3(0.);
  if (join < 1.)
    front = landscape(viewPaint,vec2(1086.+u,390.96+(87.-height)*pitchY),dx,dy,false);
  if (join > 0.) {
    back = landscape(shore,vec2(1024.+u,484.-height*pitchY),dx,dy,true);
    float rim = smoothstep(970.,1510.,abs(u));
    if (salon==1) {
      float z = 484.-height*pitchY;
      // The setting sun is in the castle painting. The far shore takes
      // the light mostly along its horizon and between the waves.
      float value = dot(back,vec3(.27,.61,.12));
      float glow = exp(-pow(abs(z-449.)/303.,2.));
      vec3 amber = mix(vec3(1.06,.87,.80),vec3(1.70,.96,.42),glow);
      back = mix(back,amber*value,.68);
      back += vec3(.88,.29,.058)*min(1.,value*2.6)*glow*(1.-.54*rim);
    } else if (salon==2) back *= vec3(1.04,.97,1.);
    else back *= vec3(.80,1.02,.91);
    back = glints(back,ray,484.-height*pitchY);
  }
  if (salon==1) front *= mix(vec3(1.),vec3(.61,.54,.63),smoothstep(690.,1080.,abs(u)));
  return sqrt(mix(front*front,back*back,join));
}
`;

export async function openView(gl, bitmap, name) {
  const bank = await bitmap(name);
  try {
    if (bank.width !== 2172 || bank.height !== 724) throw Error("Invalid landscape dimensions");
    const t = gl.TEXTURE_2D, view = gl.createTexture();
    gl.activeTexture(gl.TEXTURE12);
    gl.bindTexture(t,view);
    gl.texParameteri(t,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(t,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(t,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(t,0,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,bank);
    gl.generateMipmap(t);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(view);
      throw Error("Could not upload the landscape");
    }
    return view;
  } finally {
    bank.close();
  }
}

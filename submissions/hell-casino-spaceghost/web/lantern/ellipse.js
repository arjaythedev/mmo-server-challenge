// The alpha byte stores the signed direction of the local structure
// tensor in two nibbles. Add the pixel footprint J J^T / 12 to the
// splat's covariance before inverting it. The determinant keeps narrow
// highlights and broader, nearly isotropic patches at equal intensity.
export const weight = `
vec4 weighted(vec4 texel, vec2 d, vec2 spread, float shear) {
  int axis = int(texel.a*255.+.5);
  vec2 q = (vec2(axis >> 4, axis & 15) - 7.)*(.139 / 7.);
  vec2 diag = spread + vec2(-q.x,q.x);
  float xy = shear - q.y;
  float inv = 1. / (diag.x*diag.y - xy*xy);
  float r2 = (dot(d*d, diag.yx) - 2.*xy*d.x*d.y)*inv;
  return vec4(texel.rgb,1.) * (sqrt(inv)*exp(-.5*r2));
}`;

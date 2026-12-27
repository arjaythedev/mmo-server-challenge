
vec4 shade(vec2 p) {
  vec2 q = p - 0.5;
  vec2 i = floor(q);
  float aa = max(u_edge, 0.0001) / u_scale;
  vec2 t = clamp((q - i - 0.5) / aa + 0.5, 0.0, 1.0);
  vec4 c = texture2D(u_scene, (i + 0.5 + t) / u_sceneSize);
  if (u_sharpen > 0.0) {
    vec2 px = 1.0 / u_sceneSize;
    vec4 blur = (texture2D(u_scene, (i + 0.5 + t) / u_sceneSize + vec2(px.x, 0.0)) + texture2D(u_scene, (i + 0.5 + t) / u_sceneSize - vec2(px.x, 0.0))
               + texture2D(u_scene, (i + 0.5 + t) / u_sceneSize + vec2(0.0, px.y)) + texture2D(u_scene, (i + 0.5 + t) / u_sceneSize - vec2(0.0, px.y))) * 0.25;
    c = clamp(c + (c - blur) * u_sharpen, 0.0, 1.0);
  }
  return c;
}
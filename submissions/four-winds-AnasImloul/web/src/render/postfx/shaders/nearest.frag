
vec4 shade(vec2 p) {
  return texture2D(u_scene, (floor(p) + 0.5) / u_sceneSize);
}
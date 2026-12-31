// On WebGL 2, blend linear, premultiplied samples into an RGBA16F
// target. The range is [0,16]. Use texelFetch to keep the display and
// accumulation grids exactly aligned, even on a fractional pixel ratio.
const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(2.*p-1., 0., 1.);
}`;
const fragment = `#version 300 es
precision highp float;
uniform highp sampler2D source;
uniform float count;
out vec4 colour;
void main() {
  vec4 p = texelFetch(source, ivec2(gl_FragCoord.xy), 0);
  if (p.a == 0.) {
    colour = vec4(0.);
    return;
  }
  vec3 v = min(vec3(1.), p.rgb / p.a);
  if (count == 0.) {
    vec3 linear = mix(pow((v+.055)/1.055, vec3(2.4)), v/12.92,
                      lessThanEqual(v, vec3(.04045)));
    colour = vec4(linear, 1.) * p.a;
  } else {
    vec3 srgb = mix(1.055*pow(v,vec3(1./2.4))-.055, 12.92*v,
                    lessThanEqual(v, vec3(.0031308)));
    colour = vec4(srgb, 1.) * (p.a / count);
  }
}`;

export function webgl(canvas, renderer) {
  const gl = renderer.getContext();
  if (!gl.getExtension("EXT_color_buffer_float")) return;
  const { width, height } = canvas;
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  function image(format) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }
  const count = gl.getUniformLocation(program, "count");
  renderer.resetState();
  gl.activeTexture(gl.TEXTURE0);
  const frame = image(gl.RGBA8);
  const sum = image(gl.RGBA16F);
  const target = gl.createFramebuffer();
  const clear = new Float32Array(4);
  function dispose() {
    gl.deleteFramebuffer(target);
    gl.deleteTexture(sum);
    gl.deleteTexture(frame);
    gl.deleteProgram(program);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sum, 0);
  const valid = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  renderer.resetState();
  if (!valid) {
    dispose();
    return;
  }
  function display(n, moving) {
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, sum);
    gl.uniform1f(count, n);
    if (moving) {
      gl.enable(gl.SCISSOR_TEST);
      moving.outside((x,y,w,h) => {
        gl.scissor(x,height-y-h,w,h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      });
      gl.disable(gl.SCISSOR_TEST);
    } else gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  return {
    outside(n, moving) {
      renderer.resetState();
      gl.viewport(0, 0, width, height);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      display(n, moving);
      renderer.resetState();
    },
    take(n, present) {
      renderer.resetState();
      gl.viewport(0, 0, width, height);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, frame);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      if (n === 1) gl.clearBufferfv(gl.COLOR, 0, clear);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniform1f(count, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (present) display(n);
      renderer.resetState();
    },
    dispose,
  };
}

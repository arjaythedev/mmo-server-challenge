// Post-processing for the world view. The game draws the world at one canvas pixel per game pixel and hands that
// picture to present(); a shader scales it to the screen.
//
// To add a look: drop a file in this folder that exports { id, name, params, source } (see pixel-scaler.js),
// with its GLSL in shaders/<id>.frag beside it, and add it to SHADERS below. The GLSL defines `vec4 shade(vec2 p)`
// where p is a position in scene pixels; it can use u_scene, u_sceneSize, u_scale (screen pixels per scene pixel) and
// one u_<key> float per param. Until use() hands PostFx the loaded sources, present() declines and the plain path draws.
// Set `filter: 'nearest'` when the shader reads exact texels. To change the default look, change DEFAULT.
import nearest from './nearest.js';
import cleanEdge from './clean-edge.js';
import sharpBilinear from './sharp-bilinear.js';
import xbr from './xbr.js';
import { load, relativeTo, type Asset } from '../../core/assets.js';
import { KEYS, storage } from '../../core/storage.js';
import type { Shader, ShaderParam } from './shader.js';

export type { Shader, ShaderParam } from './shader.js';
type Values = Record<string, Record<string, number>>;
interface Saved { id?: string; values?: Values }
interface Program { p: WebGLProgram; loc: (n: string) => WebGLUniformLocation | null }

export const SHADERS: Shader[] = [xbr, cleanEdge, sharpBilinear, nearest];
export const DEFAULT = 'nearest';
/** Every shader's GLSL by id, for the boot manifest; hand the result to PostFx.use(). */
export const SHADER_SOURCES: Asset<Record<string, string>> = { path: relativeTo(import.meta.url).url('shaders/'), load: () => load(Object.fromEntries(SHADERS.map((s) => [s.id, s.source]))) };

const VERT = `attribute vec2 a; varying vec2 v_screen; void main() { v_screen = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }`;
const head = (s: Shader, fragment: string): string => `precision highp float;
varying vec2 v_screen;
uniform sampler2D u_scene; uniform vec2 u_sceneSize; uniform vec2 u_outSize; uniform vec2 u_offset; uniform float u_scale;
${s.params.map((p) => `uniform float u_${p.key};`).join('\n')}
${fragment}
void main() {
  vec2 screen = vec2(v_screen.x, 1.0 - v_screen.y) * u_outSize;
  gl_FragColor = shade(screen / u_scale + u_offset);
}`;

export class PostFx {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext | null;
  programs: Map<string, Program>;
  id: string;
  values: Values;
  tex: WebGLTexture | undefined;
  sources: Record<string, string>;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
    this.programs = new Map();
    this.sources = {};
    const saved = storage.json<Saved>(KEYS.postfx, {});
    this.id = SHADERS.some((s) => s.id === saved.id) ? saved.id! : DEFAULT;
    this.values = saved.values ?? {};
    if (!this.gl) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }

  /** The loaded GLSL by shader id (SHADER_SOURCES). */
  use(sources: Record<string, string>): void { this.sources = sources; }

  get shader(): Shader { return SHADERS.find((s) => s.id === this.id)!; }

  value(p: ShaderParam): number { return this.values[this.id]?.[p.key] ?? p.value; }

  select(id: string): void { this.id = id; this.save(); }

  set(key: string, v: number): void { (this.values[this.id] ??= {})[key] = v; this.save(); }

  reset(): void { delete this.values[this.id]; this.save(); }

  save(): void { storage.setJson(KEYS.postfx, { id: this.id, values: this.values }); }

  program(shader: Shader): Program {
    if (this.programs.has(shader.id)) return this.programs.get(shader.id)!;
    const gl = this.gl!, make = (type: GLenum, src: string): WebGLShader => {
      const o = gl.createShader(type)!;
      gl.shaderSource(o, src);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(`${shader.id}: ${gl.getShaderInfoLog(o)}`);
      return o;
    };
    const p = gl.createProgram();
    gl.attachShader(p, make(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, make(gl.FRAGMENT_SHADER, head(shader, this.sources[shader.id]!)));
    gl.linkProgram(p);
    const entry: Program = { p, loc: (n) => gl.getUniformLocation(p, n) };
    this.programs.set(shader.id, entry);
    return entry;
  }

  /** Draws `scene` onto the canvas, scaled by `scale`, starting `offset` scene pixels in. False when it cannot. */
  present(scene: HTMLCanvasElement, width: number, height: number, scale: number, offset: [number, number]): boolean {
    const gl = this.gl;
    if (!gl || this.sources[this.id] === undefined) return false;
    try {
      const shader = this.shader, { p, loc } = this.program(shader);
      if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
      gl.viewport(0, 0, width, height);
      gl.useProgram(p);
      gl.bindTexture(gl.TEXTURE_2D, this.tex!);
      const filter = shader.filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);
      const a = gl.getAttribLocation(p, 'a');
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1i(loc('u_scene'), 0);
      gl.uniform2f(loc('u_sceneSize'), scene.width, scene.height);
      gl.uniform2f(loc('u_outSize'), width, height);
      gl.uniform2f(loc('u_offset'), offset[0], offset[1]);
      gl.uniform1f(loc('u_scale'), scale);
      for (const q of shader.params) gl.uniform1f(loc(`u_${q.key}`), this.value(q));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return true;
    } catch (e) {
      console.error(e);
      this.gl = null;
      return false;
    }
  }
}

// Lighting shaders: a 2D take on the sunlight, soft shadows, day and night, lamps, cloud shadows and water of a
// ray-traced block-game shader pack, kept in the art guide's warm pixel style (everything moves in whole art pixels and
// the light falls in flat steps, no bloom or neon).
//
//   City   (CityShade)  one full-view layer drawn just under the name tags. It multiplies the picture by the light (x0..x2),
//                        so names, chat bubbles, the HUD and anything already glowing stay as they are. Shadows come from
//                        rays marched towards the sun over a height field of the city (render/shademaps.js), worked out
//                        off the main thread (render/shadework.js) and blended as the sun moves.
//   Rooms  (RoomShade)  HQ rooms, the pitch hall, the poach office and the duel track: warm key light from above, soft
//                        corners, warm or cool pools from lamps, screens and lava, and (Mid and High) window beams with dust.
//
// Setting: Off / Low / Mid / High under Settings > VIEW (key `shaders` in the saved settings). Off removes every layer,
// so the game looks exactly as it did before. Low is the gentle look: soft sun shadows, clouds, golden-hour beams, lamps
// and water, with shadows at half detail. Mid goes further: deeper shade with sky-blue shadows and light bouncing into
// it, building edges that catch the sun, shafts of light while the sun is low, early-morning mist, stronger lamp pools,
// the sky in the water, and brighter rooms with stronger window beams. High adds god rays (light traced through the air
// past each building, so bright and dark shafts cross the streets while the sun is low), sharper shadows at twice Mid's
// detail, darker contact shade where things meet the ground, glints sweeping across glass, buildings and clouds
// reflected in the water, fireflies and warm spill at night, and window beams in rooms that breathe with the air.
// Phones start on Low and other screens on Mid. If the frame rate stays under 40 for 6 seconds, the level steps down
// one (High to Mid, Mid to Low) for the rest of the visit.
// The page can force a level or a time of day for previews: ?shaders=off|low|mid|high, ?tod=0..1 (0 morning, 0.27 noon,
// 0.6 golden hour, 0.8 night).
import { sunAt } from './shademaps.js';
import { N, CELL_PX } from './cityplan.js';

const KEY = 'agiisherebro.settings', LEVELS = ['off', 'low', 'mid', 'high'], WORLD = N * CELL_PX;
let DAY = 15 * 60;                       // one game day in real seconds (setDayLength)
/** Length of one game day in real minutes (lighting, shadows, city music). Every client must use the same value. */
export function setDayLength(minutes) { if (minutes > 0) DAY = minutes * 60; }
const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
let dropped = 0;                         // levels stepped down after slow spells this visit
const listeners = new Set();

/** The level a phone or computer starts on when the player hasn't picked one. */
export function defaultShaders() {
  try { return matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600 ? 'low' : 'mid'; } catch { return 'mid'; }
}
/** The level in use now: the URL's, else the saved setting, else the default; each slow spell steps it down one (not below Low). */
export function shadeLevel() {
  let l = q.get('shaders');
  if (!LEVELS.includes(l)) { try { l = JSON.parse(localStorage.getItem(KEY) || '{}').shaders; } catch { l = null; } }
  if (!LEVELS.includes(l)) l = defaultShaders();
  return l === 'off' ? l : LEVELS[Math.max(1, LEVELS.indexOf(l) - dropped)];
}
/** Calls fn(level) whenever the setting changes (Settings screen, another tab, or the slow-frame drop). Returns an undo. */
export function onShadeChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const notify = () => { const l = shadeLevel(); listeners.forEach(f => f(l)); };
if (typeof window !== 'undefined') {
  window.addEventListener('agiisherebro:settings', notify);
  window.addEventListener('storage', e => { if (e.key === KEY) notify(); });
}
/** Time of day 0..1 from the shared game clock (seconds), so every player sees the same sky. */
export function dayFraction(now) { const t = parseFloat(q.get('tod')); return Number.isFinite(t) ? t : ((now / DAY) + 0.1) % 1; }

// ------------------------------------------------------------------ city
const CITY_VERT = `
precision highp float;
uniform mat4 uProjectionMatrix;
uniform mat4 uViewMatrix;
attribute vec2 inPosition;
varying vec2 vLocal;
void main() { gl_Position = uProjectionMatrix * uViewMatrix * vec4(inPosition, 1.0, 1.0); vLocal = inPosition; }`;

const NOISE = `
float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}`;

const CITY_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vLocal;
uniform vec2 uOrigin;
uniform sampler2D uShadow;    // L: shadow at the last sun position, A: at the next (255 lit .. 0 shadow)
uniform sampler2D uStat;      // R: lamp and window light, G: water, B: open sky (ambient occlusion), A: height
uniform float uMix, uLamps, uGolden, uTime, uHigh, uUltra, uHyper, uMoon, uWorld, uLow, uMist;
uniform vec3 uAmb, uSun;
uniform vec2 uDir;            // towards the sun on the ground, y down
${NOISE}
void main() {
  vec2 w = floor(uOrigin + vLocal) + 0.5;                       // one value per art pixel, so the light stays pixel-crisp
  vec2 uv = w / uWorld;
  vec3 light = uAmb + uSun * 0.9;
  if (uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0) {
    vec2 s = texture2D(uShadow, uv).ra;
    vec4 st = texture2D(uStat, uv);
    float vis = mix(s.x, s.y, uMix);
    vec2 cp = w / 560.0 + uTime * vec2(0.011, 0.004);           // cloud shadows drifting with the wind
    float c = noise(cp);
    if (uHigh > 0.5) c = c * 0.62 + noise(cp * 2.3 + 17.0) * 0.38;
    float sunVis = vis * (1.0 - mix(0.55, 0.72, uUltra) * smoothstep(0.56, 0.76, c));
    if (uUltra < 0.5) {                                          // Low: the gentle look
      light = uAmb * (0.7 + 0.3 * st.b) + uSun * sunVis;
      if (uGolden > 0.01) {                                      // golden hour: soft beams along the sun's direction
        float b = noise(vec2(dot(w, vec2(-uDir.y, uDir.x)) / 40.0, uTime * 0.04));
        light += vec3(1.0, 0.78, 0.45) * uGolden * 0.18 * smoothstep(0.55, 0.85, b) * sunVis;
      }
      light += vec3(1.0, 0.7, 0.46) * st.r * uLamps * 1.0;     // street lamps and lit windows
    } else {                                                     // Mid and High: deeper shade, sky-blue shadows, lit edges, light shafts
      float day = clamp(dot(uSun, vec3(0.4)), 0.0, 1.0);
      vec3 sky = mix(vec3(0.74, 0.84, 1.12), vec3(0.8, 0.86, 1.08), uMoon);
      light = uAmb * (0.5 + 0.5 * st.b) * mix(vec3(1.0), sky, (1.0 - sunVis) * 0.9) + uSun * sunVis * 1.15;
      light += uSun * vec3(1.0, 0.86, 0.66) * 0.16 * (1.0 - sunVis) * smoothstep(0.0, 0.5, vis);   // light bouncing into the shade
      float hp = st.a * 12.75, hs = texture2D(uStat, uv + uDir / 400.0).a * 12.75;   // height here and one cell towards the sun
      float rim = smoothstep(0.25, 1.6, hp - hs) * sunVis;        // edges that face the sun catch it
      light += mix(vec3(1.0, 0.82, 0.55), uSun, 0.4) * rim * (0.32 + 0.3 * uLow);
      float along = dot(w, vec2(-uDir.y, uDir.x));               // shafts of light while the sun is low, broken by the clouds
      float shaft = smoothstep(0.5, 0.82, noise(vec2(along / 34.0, uTime * 0.035))) * (1.0 - smoothstep(0.5, 0.8, c));
      light += mix(vec3(1.0, 0.9, 0.72), vec3(1.0, 0.72, 0.4), uGolden) * (uLow * 0.2 + uGolden * 0.16) * shaft * day * (0.4 + 0.6 * sunVis);
      float lamp = st.r * uLamps;                                // lamps: brighter, warmer pools that fall off in steps
      light += vec3(1.0, 0.66, 0.4) * lamp * 1.35 + vec3(1.0, 0.85, 0.6) * smoothstep(0.55, 0.9, lamp) * 0.25 * uLamps;
      if (uHyper > 0.5) {
        // light in the air: march towards the sun through the shadow map; lit gaps between towers send shafts into the
        // shade, and shade casts darker streaks through the haze
        float haze = (0.4 + 0.6 * max(uLow, uMist)) * day, air = 0.0, j = hash(w) * 26.0;
        for (int i = 1; i <= 12; i++) {
          vec2 q = (w + uDir * (float(i) * 26.0 + j)) / uWorld;
          vec2 sv = texture2D(uShadow, q).ra; air += mix(sv.x, sv.y, uMix);
        }
        air /= 12.0;
        vec3 airCol = mix(vec3(1.0, 0.92, 0.78), vec3(1.0, 0.7, 0.38), uGolden);
        light *= 1.0 - 0.16 * (1.0 - sunVis) * day;               // High: deeper in the shade, so the shafts read
        float ray = smoothstep(0.62, 0.9, air);                    // only clear gaps make a ray, with crisp sides
        light += airCol * uSun * 0.68 * haze * ray * (1.0 - sunVis);                              // bright shafts across the shade
        light *= 1.0 - 0.26 * haze * smoothstep(0.55, 0.9, 1.0 - air) * sunVis;                  // and dark ones across the sun
        // finer contact shade at the foot of anything standing
        float occ = 0.0;
        for (int i = 0; i < 4; i++) {
          vec2 o = vec2(i == 0 ? 1.0 : i == 1 ? -1.0 : 0.0, i == 2 ? 1.0 : i == 3 ? -1.0 : 0.0) * 0.55 / 400.0;
          occ += max(0.0, texture2D(uStat, uv + o).a * 12.75 - hp);
        }
        light *= 1.0 - 0.18 * clamp(occ / 3.0, 0.0, 1.0);
        // glass catches the sky: a slow sheen sweeps across lit windows, with the odd sparkle
        if (st.r > 0.12 && st.g < 0.5) {
          float sweep = smoothstep(0.035, 0.0, abs(fract(dot(w, vec2(0.004, 0.0065)) - uTime * 0.05) - 0.5));
          float spark = step(0.965, hash(floor(w / 3.0) + floor(uTime * 2.0)));
          light += vec3(1.0, 0.96, 0.86) * (sweep * 0.5 + spark * 0.35) * smoothstep(0.12, 0.4, st.r) * day * (0.3 + 0.7 * sunVis);
        }
        // under the moon, warm lamp light spills further and fireflies drift over the grass in the parks
        if (uMoon > 0.5) {
          vec2 fp = w / 24.0 + vec2(sin(uTime * 0.3 + floor(w.y / 24.0)), cos(uTime * 0.23 + floor(w.x / 24.0))) * 0.35;
          float ff = step(0.94, hash(floor(fp))) * step(length(fract(fp) - 0.5), 0.05) * step(0.5, sin(uTime * 2.0 + hash(floor(fp)) * 30.0));
          light += vec3(0.9, 1.0, 0.45) * ff * 1.4 * step(hp, 0.05) * step(st.g, 0.5) * step(0.9, st.b);
          light += vec3(1.0, 0.7, 0.42) * smoothstep(0.02, 0.3, st.r) * (1.0 - smoothstep(0.3, 0.6, st.r)) * 0.2 * uLamps;   // spill reaches the dim edges only
        }
      }
      vec3 knee = min(light, vec3(1.25)) + max(light - 1.25, 0.0) * 0.3;   // at night, crowded lamps never wash out to white
      light = mix(light, knee, uMoon);
      if (uMist > 0.01) {                                        // early-morning mist drifting through the streets
        float m = noise(w / 230.0 + vec2(uTime * 0.006, uTime * 0.002)) * 0.6 + noise(w / 90.0 - uTime * 0.01) * 0.4;
        light = mix(light, vec3(1.12, 1.1, 1.08), smoothstep(0.42, 0.75, m) * 0.38 * uMist);
      }
    }
    if (st.g > 0.5) {                                            // water: moving ripples and sun (or moon) glints
      vec2 wp = floor(w / 2.0);
      light *= 0.9 + 0.2 * noise(wp * vec2(0.09, 0.3) + vec2(uTime * 0.45, uTime * 0.18));
      float g = noise(wp * 0.6 + uTime * vec2(0.8, 0.3));
      light += step(mix(0.88, 0.82, uUltra), g) * (dot(uSun, vec3(0.6)) * mix(1.5, 1.9, uUltra) * sunVis + mix(0.35, 0.6, uUltra) * uMoon);
      if (uUltra > 0.5) light *= mix(vec3(1.0), vec3(0.94, 1.02, 1.14), 0.8);   // the sky in the water
      if (uHyper > 0.5) {
        light *= 0.88 + 0.28 * smoothstep(0.4, 0.75, c);          // clouds drifting across the reflection
        float tall = 0.0;                                        // whatever stands on the bank above shows upside down
        for (int i = 1; i <= 3; i++) tall = max(tall, texture2D(uStat, uv - vec2(0.0, float(i) * 0.8 / 400.0)).a * 12.75 - float(i) * 0.6);
        light *= 1.0 - 0.22 * clamp(tall, 0.0, 1.0);
        float ca = abs(noise(w / 9.0 + uTime * vec2(0.35, 0.2)) - noise(w / 7.0 - uTime * vec2(0.2, 0.31)));
        light += vec3(0.9, 1.0, 1.0) * step(ca, 0.03) * 0.3 * (0.3 + 0.7 * sunVis) * clamp(dot(uSun, vec3(0.4)), 0.0, 1.0);   // bright ripple lines
      }
    }
  }
  float steps = mix(20.0, 24.0, uUltra) + 4.0 * uHyper; light = floor(light * steps + 0.5) / steps;   // flat steps, like hand-shaded pixel art
  gl_FragColor = vec4(clamp(light * 0.5, 0.0, 1.0), 1.0);        // drawn with a 2x multiply: picture * light * 2
}`;

const CAT_KEYS = ['kind', 'tags', 'w', 'h', 'lights'];

/** City lighting. Create once in CityScene.create, call update(worldView, now) every frame. */
export class CityShade {
  constructor(scene, plan, catalog) {
    this.sc = scene; this.plan = plan; this.level = 'off'; this.S = 0; this.gl = scene.sys.renderer.gl || null;
    this.mix = 1; this.pending = null; this.slow = 0; this.ready = false; this.seq = 0;
    if (!this.gl) return;                                          // canvas renderer: no shaders
    const cat = {}; for (const [n, s] of Object.entries(catalog)) if (s && s.kind !== 'tile') { const o = {}; CAT_KEYS.forEach(k => { if (s[k] !== undefined) o[k] = s[k]; }); cat[n] = o; }
    this.cat = cat;
    this.objects = plan.objects.map(o => ({ n: o.n, x: o.x, y: o.y, w: o.w, h: o.h, k: o.k, podium: o.podium }));
    const base = new Phaser.Display.BaseShader('cityShade', CITY_FRAG, CITY_VERT, {});
    this.layer = scene.add.shader(base, 0, 0, 16, 16).setOrigin(0).setDepth(5e4 - 2).setVisible(false);
    const flush = this.layer.flush.bind(this.layer);
    this.layer.flush = () => { if (this.bind()) { const gl = this.gl; gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.DST_COLOR, gl.SRC_COLOR); flush(); } };
    this.texShadow = this.makeTex(); this.texStat = this.makeTex();
    this.off = onShadeChange(l => this.setLevel(l));
    scene.events.once('shutdown', () => this.destroy()); scene.events.once('destroy', () => this.destroy());
    this.setLevel(shadeLevel());
  }
  makeTex() {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  upload(tex, fmt, size, data) {
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt, size, size, 0, fmt, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.sc.sys.renderer.pipelines.rebind?.();                     // tell Phaser its texture unit 0 changed
  }
  setLevel(l) {
    if (!this.gl || l === this.level) return;
    this.level = l; this.layer.setVisible(false); this.ready = false;
    if (l === 'off') { this.worker?.terminate(); this.worker = null; this.S = 0; return; }
    const S = { low: 400, mid: 800, high: 1600 }[l];
    if (S !== this.S || !this.worker) {
      this.worker?.terminate(); this.S = S; this.prev = null; this.next = null; this.pending = null;
      this.worker = this.startWorker();
    }
  }
  startWorker() {
    let w;
    try { w = new Worker(new URL('./shadework.js', import.meta.url), { type: 'module' }); }
    catch { w = this.inlineWorker(); }
    w.onmessage = e => this.onWorker(e.data);
    w.onerror = () => { if (!this.fellBack) { this.fellBack = true; this.worker = this.inlineWorker(); this.worker.onmessage = e => this.onWorker(e.data); this.initWorker(this.worker); } };
    this.initWorker(w);
    return w;
  }
  initWorker(w) { w.postMessage({ type: 'init', S: this.S, ground: this.plan.ground, objects: this.objects, cat: this.cat }); }
  /** No module workers (very old browsers): the same work on the main thread, a little at a time. */
  inlineWorker() {
    const me = { onmessage: null, terminate() { me.dead = true; } };
    me.postMessage = m => import('./shadework.js').catch(() => null).then(() => import('./shademaps.js')).then(M => {
      setTimeout(() => {
        if (me.dead) return;
        if (m.type === 'init') { me.H = M.heights({ ground: m.ground, objects: m.objects }, m.cat, m.S); me.S = m.S; me.onmessage?.({ data: { type: 'statics', data: M.statics({ ground: m.ground, objects: m.objects }, m.cat, me.H, m.S) } }); }
        else if (m.type === 'shadow' && me.H) me.onmessage?.({ data: { type: 'shadow', id: m.id, data: M.shadow(me.H, me.S, m.sun) } });
      }, 0);
    });
    return me;
  }
  onWorker(m) {
    if (m.type === 'statics') { this.upload(this.texStat, this.gl.RGBA, N, m.data); this.statOk = true; this.ask(); }
    else if (m.type === 'shadow' && this.pending && m.id === this.pending.id) {
      const p = this.pending; this.pending = null;
      if (!this.next) { this.prev = this.next = { f: p.f, data: m.data }; this.mix = 1; }
      else { this.prev = this.next; this.next = { f: p.f, data: m.data }; this.mix = 0; }
      const S = this.S, two = new Uint8Array(S * S * 2), a = this.prev.data, b = this.next.data;
      for (let i = 0; i < S * S; i++) { two[i * 2] = a[i]; two[i * 2 + 1] = b[i]; }
      this.upload(this.texShadow, this.gl.LUMINANCE_ALPHA, S, two);
      this.shadowAt = performance.now(); this.ready = this.statOk;
    }
  }
  /** Ask for the shadows of where the sun will be a few seconds from now. */
  ask(ahead = 0) {
    if (!this.worker || this.pending || !this.statOk) return;
    const f = dayFraction(this.now ?? Date.now() / 1000) + ahead, sun = sunAt(f);
    this.pending = { id: ++this.seq, f };
    this.worker.postMessage({ type: 'shadow', id: this.seq, sun: { dx: sun.dx, dy: sun.dy, el: sun.el }, maxCells: { low: 10, mid: 14, high: 16 }[this.level] });
  }
  update(view, now) {
    if (!this.gl || this.level === 'off') return;
    this.now = now;
    const STEP = { low: 10, mid: 6, high: 5 }[this.level];                  // seconds between shadow updates as the sun moves
    if (this.ready && !this.pending && performance.now() - this.shadowAt > STEP * 1000) this.ask(STEP / DAY);
    if (this.ready) this.mix = Math.min(1, (performance.now() - this.shadowAt) / (STEP * 1000));
    this.layer.setVisible(this.ready);
    const x0 = Math.floor(view.x) - 2, y0 = Math.floor(view.y) - 2, w = Math.ceil(view.width) + 4, h = Math.ceil(view.height) + 4;
    this.layer.setPosition(x0, y0); if (this.layer.width !== w || this.layer.height !== h) this.layer.setSize(w, h);
    this.origin = [x0, y0];
    if (this.level === 'high' || this.level === 'mid') {            // a slow spell: step down one level for this visit
      const fps = this.sc.game.loop.actualFps;
      this.slow = fps < 40 ? this.slow + this.sc.game.loop.delta : 0;
      if (this.slow > 6000 && !q.get('shaders')) { dropped++; this.slow = 0; notify(); }
    }
  }
  /** Set this frame's uniforms and textures, just before the layer draws. */
  bind() {
    if (!this.ready || !this.layer.program) return false;
    const gl = this.gl, p = this.layer.program.webGLProgram, U = this.loc || (this.loc = {}), at = n => (n in U ? U[n] : (U[n] = gl.getUniformLocation(p, n)));
    const f = dayFraction(this.now ?? Date.now() / 1000), sun = sunAt(f), t = (this.now ?? 0) % 100000;
    gl.uniform2f(at('uOrigin'), this.origin[0], this.origin[1]);
    gl.uniform1f(at('uWorld'), WORLD); gl.uniform1f(at('uMix'), this.mix); gl.uniform1f(at('uTime'), t);
    gl.uniform1f(at('uHigh'), 1); gl.uniform1f(at('uUltra'), this.level === 'low' ? 0 : 1); gl.uniform1f(at('uHyper'), this.level === 'high' ? 1 : 0);
    const day = !sun.moon, low = day ? 1 - Math.min(1, Math.max(0, (sun.el * 180 / Math.PI - 8) / 24)) : 0;
    const mist = day ? Math.max(0, 1 - Math.abs(((f + 0.07) % 1) - 0.06) / 0.09) : 0;   // strongest just after dawn
    gl.uniform1f(at('uLow'), low); gl.uniform1f(at('uMist'), mist); gl.uniform1f(at('uLamps'), sun.lamps); gl.uniform1f(at('uGolden'), sun.golden);
    gl.uniform1f(at('uMoon'), sun.moon ? 1 : 0); gl.uniform3f(at('uAmb'), ...sun.amb); gl.uniform3f(at('uSun'), ...sun.sun); gl.uniform2f(at('uDir'), sun.dx, sun.dy);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texShadow); gl.uniform1i(at('uShadow'), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texStat); gl.uniform1i(at('uStat'), 2);
    gl.activeTexture(gl.TEXTURE0);
    return true;
  }
  destroy() {
    if (this.dead) return; this.dead = true;
    this.off?.(); this.worker?.terminate(); this.worker = null; this.layer?.destroy();
    if (this.gl && !this.gl.isContextLost()) { this.gl.deleteTexture(this.texShadow); this.gl.deleteTexture(this.texStat); }
  }
}

// ------------------------------------------------------------------ rooms
const ROOM_FRAG = `
precision mediump float;
uniform sampler2D uMainSampler;
varying vec2 outTexCoord;
uniform float uTime, uHigh, uUltra, uHyper, uPx;
uniform vec2 uRes;
uniform vec4 uL[6];           // x, y (0..1 of the view, y down), radius (fraction of view height), strength
uniform vec3 uLC[6];
${NOISE}
void main() {
  vec4 col = texture2D(uMainSampler, outTexCoord);
  vec2 px = floor(vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uPx);      // art pixel, y down
  vec2 uv = (px + 0.5) * uPx / uRes;
  float asp = uRes.x / uRes.y;
  vec3 light = mix(vec3(1.14, 1.08, 0.96), vec3(0.84, 0.87, 0.98), smoothstep(0.0, 1.0, uv.y));   // warm key light from above
  if (uUltra > 0.5) light = mix(vec3(1.22, 1.12, 0.94), vec3(0.76, 0.82, 1.0), smoothstep(0.0, 1.0, uv.y));
  float corner = smoothstep(0.3, 0.95, length((uv - 0.5) * vec2(asp, 1.0)));
  light *= 1.0 - mix(0.42, 0.5, uUltra) * corner;                                          // soft dark corners
  if (uUltra > 0.5) light *= mix(vec3(1.0), vec3(0.86, 0.9, 1.1), corner);                 // and a cool tint in them
  for (int i = 0; i < 6; i++) {
    float k = 1.0 - clamp(length((uv - uL[i].xy) * vec2(asp, 1.0)) / max(uL[i].z, 0.001), 0.0, 1.0);
    light += uLC[i] * uL[i].w * (mix(1.6, 2.1, uUltra) + 0.4 * uHyper) * k * k;
  }
  if (uHigh > 0.5) {                                             // window beams from the upper left, dust drifting in them
    float band = dot(uv * vec2(asp, 1.0), vec2(0.78, -0.62));
    float beam = smoothstep(0.6, 0.95, sin(band * 10.0 + 1.3)) * (1.0 - smoothstep(0.1, 0.9, uv.y));
    beam *= 1.0 + uHyper * (0.4 * noise(vec2(band * 6.0, uTime * 0.25)) - 0.1);   // High: the beams breathe as air moves
    light += vec3(1.0, 0.86, 0.6) * (mix(0.13, 0.22, uUltra) + 0.08 * uHyper) * beam;
    vec2 d = px + vec2(-uTime * 3.0, uTime * 1.5);
    float mote = step(0.985 - 0.01 * uHyper, hash(floor(d / 3.0))) * step(fract(d.x / 3.0), 0.34) * step(fract(d.y / 3.0), 0.34);
    light += vec3(0.35, 0.3, 0.2) * mote * beam * mix(3.0, 4.0, uUltra);
  }
  float steps = mix(20.0, 24.0, uUltra) + 4.0 * uHyper; light = floor(light * steps + 0.5) / steps;
  gl_FragColor = vec4(col.rgb * light, col.a);
}`;

const ROOM_KEYS = ['HQScene', 'PitchScene', 'PoachScene', 'DuelScene'];
/** Default pools per scene, in view fractions: [x, y, radius, strength, r, g, b]. */
const ROOM_LIGHTS = {
  PitchScene: [[0.5, 0.12, 0.55, 0.14, 1, 0.85, 0.6]],             // stage spot
  PoachScene: [[0.25, 0.05, 0.5, 0.08, 1, 0.9, 0.7], [0.75, 0.05, 0.5, 0.08, 1, 0.9, 0.7]],   // ceiling lights
  DuelScene: [[0.5, 0.0, 0.7, 0.1, 1, 0.86, 0.62]],
  HQScene: [],
};
let RoomPipe = null;
function roomClass() {
  if (RoomPipe) return RoomPipe;
  RoomPipe = class RoomShade extends Phaser.Renderer.WebGL.Pipelines.PostFXPipeline {
    constructor(game) { super({ game, name: 'RoomShade', fragShader: ROOM_FRAG }); this.lights = []; this.high = 1; this.ultra = 1; this.hyper = 0; this.cam = null; }
    onDraw(rt) {
      const r = this.renderer, cam = this.cam, z = cam ? cam.zoom : 1;
      this.set1f('uTime', (this.game.loop.time / 1000) % 10000); this.set1f('uHigh', this.high); this.set1f('uUltra', this.ultra); this.set1f('uHyper', this.hyper); this.set1f('uPx', z);
      this.set2f('uRes', r.width, r.height);
      const L = new Float32Array(24), C = new Float32Array(18);
      const scene = cam?.scene, key = scene?.sys.settings.key, list = [...(ROOM_LIGHTS[key] || []), ...((scene && scene.shadeLights) || []).map(l => worldLight(cam, r, l))];
      list.slice(0, 6).forEach((l, i) => { L.set(l.slice(0, 4), i * 4); C.set(l.slice(4, 7), i * 3); });
      this.set4fv('uL', L); this.set3fv('uLC', C);
      this.bindAndDraw(rt);
    }
  };
  return RoomPipe;
}
/** A light given in world units ({ x, y, r, k, c: [r,g,b] }) as view fractions for the shader. */
function worldLight(cam, r, l) {
  const sx = (l.x - cam.worldView.x) * cam.zoom + cam.x, sy = (l.y - cam.worldView.y) * cam.zoom + cam.y;
  return [sx / r.width, sy / r.height, l.r * cam.zoom / r.height, l.k ?? 0.15, ...(l.c || [1, 0.8, 0.55])];
}

/** Adds or removes the room lighting on a camera to match the setting. Only the four room scenes get it (their HUD
 *  scenes on top are left alone, so the light isn't applied twice). Safe to call again; returns true when it's on. */
export function applyRoomShade(cam) {
  const scene = cam?.scene, r = scene?.sys.renderer;
  if (!scene || !r?.pipelines || !ROOM_KEYS.includes(scene.sys.settings.key)) return false;
  if (!r.pipelines.postPipelineClasses?.has?.('RoomShade')) r.pipelines.addPostPipeline('RoomShade', roomClass());
  const sync = () => {
    if (!cam.scene) return;
    const l = shadeLevel(); cam.removePostPipeline('RoomShade');
    if (l === 'off') return;
    cam.setPostPipeline('RoomShade');
    const p = cam.getPostPipeline('RoomShade'), list = Array.isArray(p) ? p : [p];
    list.forEach(x => { if (x) { x.cam = cam; x.high = 1; x.ultra = l === 'low' ? 0 : 1; x.hyper = l === 'high' ? 1 : 0; } });
  };
  if (!cam._roomShade) {
    cam._roomShade = onShadeChange(sync);
    scene.events.once('shutdown', () => { cam._roomShade?.(); cam._roomShade = null; cam.removePostPipeline?.('RoomShade'); });
  }
  sync();
  return shadeLevel() !== 'off';
}

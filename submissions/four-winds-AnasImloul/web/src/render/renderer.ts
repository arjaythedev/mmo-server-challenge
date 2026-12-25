// The frame. The world is drawn at one canvas pixel per game pixel into a scene canvas, in stages that features add to,
// then scaled to the screen by the post-processing shader; words and arrows go on top at screen scale, and last the HUD
// gets its turn to update.
//
//   ground  straight onto the scene, under everything that stands (terrain, rings on the ground)
//   sprites things that stand, pushed into frame.sprites; drawn sorted by their base, so nearer ones cover farther
//   air     straight onto the scene, over what stands (particles, light, darkness)
//   screen  at screen scale over the scene (names, speech, numbers, arrows)
//   hud     the page's own elements, once a frame

import type { Point } from '../content/data.js';
import { FRAME_MS, UNIT } from '../world/grid.js';
import { isMissing } from '../core/assets.js';
import type { PostFx } from './postfx/index.js';
import type { Painter } from './painter.js';

export interface View { zoom: number; x: number; y: number; w: number; h: number }

/** What the view follows and whether it may shake, handed over by main.ts: the renderer reads no game state or settings. */
export interface Camera {
  /** Where the view centres at `now`, in game units (you, glided between steps), or null before you're in the world. */
  target(now: number): Point | null;
  /** Where you stand, for how near a jolt is, or null before you're in the world. */
  stand(): Readonly<Point> | null;
  /** The layer you are on: 0 on foot, 1 the rooftops, 2 on water, 3 on lava. */
  plane(): number;
  /** Whether a jolt may shake the view (the shake setting, and not calm motion). */
  shakes(): boolean;
}

/** Something that stands in the world: painted by a function, or a whole image or a cut of one at (x, y). */
export interface Sprite {
  base: number;
  paint?: (g: Painter) => void;
  img?: CanvasImageSource; x?: number; y?: number; sx?: number; sy?: number; sw?: number; sh?: number;
  name?: string;
  /** Foot x, foot y and height of someone a tall prop in front of them should not hide. */
  see?: [x: number, y: number, h: number];
}

const SEE_THROUGH = 0.45, TALL = 40;
const sizeOf = (i: CanvasImageSource): [number, number] => (i instanceof HTMLImageElement || i instanceof HTMLCanvasElement || i instanceof OffscreenCanvas || i instanceof ImageBitmap ? [i.width, i.height] : [0, 0]);

/** Words over someone's head, or (with bar) their health. */
export interface Label {
  x: number; y: number; alpha?: number;
  text?: string; title?: string; chat?: string | null; pet?: boolean; mine?: boolean;
  /** The name's colour (a clan's), and the title's. */
  colour?: string; titleColour?: string;
  bar?: number;
}

export interface Frame {
  now: number; dpr: number;
  /** Screen pixels per game pixel. */
  scale: number;
  /** The animation frame (FRAME_MS each). */
  tick: number;
  /** The scene canvas, translated so game pixels draw where they are. */
  g: Painter;
  view: View;
  /** The layer you are on: 0 on foot, 1 the rooftops, 2 on water, 3 on lava. */
  plane: number;
  /** Where you are drawn, in game pixels, snapped to screen pixels. */
  me: Point;
  sprites: Sprite[];
  labels: Label[];
  /** Hitboxes and the like for the debug view, when it's on. */
  debug: Record<string, unknown>[] | null;
  /** Seconds since the particles last moved, from the air stage on. */
  dt: number;
}

/** The screen-scale overlay: g is the screen canvas at CSS px; sx and sy turn game pixels into CSS px. */
export interface Overlay { g: Painter; now: number; dpr: number; zoom: number; sx: (x: number) => number; sy: (y: number) => number; frame: Frame }

type Stage = 'ground' | 'sprites' | 'air';
type Hook<F> = { order: number; fn: (f: F) => void };

const SHAKE_MS = 260, CENTRE: Point = [5000, 5000];

export class Renderer {
  readonly view: View = { zoom: 3, x: 0, y: 0, w: 0, h: 0 };
  /** The debug view: hitboxes and footprints over the world. */
  debug = false;
  private readonly scene = document.createElement('canvas');
  private readonly sceneG = this.scene.getContext('2d')!;
  private readonly screenG: CanvasRenderingContext2D;
  private readonly stages: Record<Stage, Hook<Frame>[]> = { ground: [], sprites: [], air: [] };
  private readonly screen: Hook<Overlay>[] = [];
  private readonly hud: Hook<number>[] = [];
  private readonly steps: Hook<number>[] = [];
  private readonly shake = { until: 0, amp: 0 };
  private dtSource: (now: number) => number = () => 0;
  private readonly failed = new WeakSet<object>();

  constructor(private readonly canvas: HTMLCanvasElement, private readonly post: PostFx, private readonly camera: Camera) {
    this.screenG = canvas.getContext('2d')!;
  }

  /** The effects system: moved each frame, which says how long it has been, and drawn over what stands, after spells. */
  clock(fx: { update(now: number): number; draw(g: Painter): void }): void { this.dtSource = (now) => fx.update(now); this.add('air', 40, (f) => fx.draw(f.g)); }

  add(stage: Stage, order: number, fn: (f: Frame) => void): () => void { return this.hook(this.stages[stage], order, fn); }
  overlay(order: number, fn: (o: Overlay) => void): () => void { return this.hook(this.screen, order, fn); }
  /** A model's step each frame, before anything is drawn: state that follows time rather than messages. */
  update(order: number, fn: (now: number) => void): () => void { return this.hook(this.steps, order, fn); }
  /** Something on the page to update every frame. */
  onFrame(order: number, fn: (now: number) => void): () => void { return this.hook(this.hud, order, fn); }

  get sceneCanvas(): HTMLCanvasElement { return this.scene; }
  /** The post-processing look, for Settings to pick and tune. */
  get postfx(): PostFx { return this.post; }

  /** A point on the page (CSS px) in world units, as of the last frame drawn. */
  toWorld(px: number, py: number): Point {
    const v = this.view;
    return [(px / v.zoom + v.x) / UNIT, (py / v.zoom + v.y) / UNIT];
  }

  /** A point in world units on the page (CSS px), as of the last frame drawn. */
  toPage(x: number, y: number): Point {
    const v = this.view;
    return [(x * UNIT - v.x) * v.zoom, (y * UNIT - v.y) * v.zoom];
  }

  zoomBy(d: number): void { this.view.zoom = Math.min(4, Math.max(2, this.view.zoom + d)); }

  /** Shakes the view for a moment, harder the nearer (x, y) is to you. */
  jolt(x: number, y: number, amp: number): void {
    if (!this.camera.shakes()) return;
    const me = this.camera.stand(), d = me ? Math.hypot(x - me[0], y - me[1]) : 0;
    if (d > 300) return;
    this.shake.amp = Math.max(this.shake.until > performance.now() ? this.shake.amp : 0, amp);
    this.shake.until = performance.now() + SHAKE_MS;
  }

  /** Sizes the canvas to the window. */
  resize(): void {
    const dpr = devicePixelRatio || 1;
    this.canvas.width = Math.round(innerWidth * dpr);
    this.canvas.height = Math.round(innerHeight * dpr);
  }

  draw(now: number): void {
    for (const h of this.steps) this.run(h, now);
    const { canvas, scene, view } = this;
    const dpr = devicePixelRatio || 1, s = view.zoom * dpr;
    const [mx, my] = this.camera.target(now) ?? CENTRE, hx = mx * UNIT, hy = my * UNIT;
    const viewW = canvas.width / s, viewH = canvas.height / s;
    const ox = Math.round(hx * s) / s, oy = Math.round(hy * s) / s;
    const [jx, jy] = this.jitter(now, s);
    const camX = ox - Math.floor(canvas.width / 2) / s + jx, camY = oy - Math.floor(canvas.height / 2) / s + jy;
    const ix = Math.floor(camX), iy = Math.floor(camY), sw = Math.ceil(viewW) + 2, sh = Math.ceil(viewH) + 2;
    if (scene.width !== sw || scene.height !== sh) { scene.width = sw; scene.height = sh; }
    const g = this.sceneG;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, sw, sh);
    g.imageSmoothingEnabled = false;
    Object.assign(view, { x: ix, y: iy, w: sw, h: sh });
    g.setTransform(1, 0, 0, 1, -ix, -iy);
    const plane = this.camera.plane();
    const f: Frame = { now, dpr, scale: s, tick: Math.floor(now / FRAME_MS), g, view, plane, me: [ox, oy], sprites: [], labels: [], debug: this.debug ? [] : null, dt: 0 };
    for (const h of this.stages.ground) this.run(h, f);
    for (const h of this.stages.sprites) this.run(h, f);
    f.sprites.sort((a, b) => a.base - b.base);
    const seen = f.sprites.filter((p) => p.see);
    for (const p of f.sprites) {
      if (p.paint) p.paint(g);
      else if (p.img && isMissing(p.img)) { if (p.sw) block(g, p.x ?? 0, p.y ?? 0, p.sw, p.sh ?? 0); }
      else if (p.img && p.sw) g.drawImage(p.img, p.sx ?? 0, p.sy ?? 0, p.sw, p.sh ?? 0, p.x ?? 0, p.y ?? 0, p.sw, p.sh ?? 0);
      else if (p.img) {
        const x = p.x ?? 0, y = p.y ?? 0, [w, h] = sizeOf(p.img);
        const hides = h >= TALL && seen.some((s) => s.base < p.base && s.see![0] + 8 > x && s.see![0] - 8 < x + w && s.see![1] > y && s.see![1] - s.see![2] < y + h);
        if (hides) faded(g, SEE_THROUGH, () => g.drawImage(p.img!, x, y));
        else g.drawImage(p.img, x, y);
      }
    }
    f.dt = this.dtSource(now);
    for (const h of this.stages.air) this.run(h, f);
    Object.assign(view, { x: camX, y: camY, w: viewW, h: viewH });
    const screen = this.screenG;
    screen.setTransform(1, 0, 0, 1, 0, 0);
    screen.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.post.present(scene, canvas.width, canvas.height, s, [camX - ix, camY - iy])) {
      screen.imageSmoothingEnabled = false;
      screen.drawImage(scene, -(camX - ix) * s, -(camY - iy) * s, sw * s, sh * s);
    }
    const z = view.zoom;
    screen.setTransform(dpr, 0, 0, dpr, 0, 0);
    screen.textAlign = 'center';
    screen.lineWidth = 3;
    screen.lineJoin = 'round';
    screen.strokeStyle = 'rgb(14 9 8 / 0.9)';
    const o: Overlay = { g: screen, now, dpr, zoom: z, sx: (x) => (x - view.x) * z, sy: (y) => (y - view.y) * z, frame: f };
    for (const h of this.screen) this.run(h, o);
    for (const h of this.hud) this.run(h, now);
  }

  /** Where the shake puts the view now, rounded to screen pixels. */
  private jitter(now: number, s: number): [number, number] {
    if (now >= this.shake.until) return [0, 0];
    const k = this.shake.amp * ((this.shake.until - now) / SHAKE_MS) ** 2, r = () => Math.round((Math.random() * 2 - 1) * k * s) / s;
    return [r(), r()];
  }

  /** Runs a hook. One that throws is logged once and the frame goes on: a broken feature mustn't stop the game. */
  private run<F>(h: Hook<F>, arg: F): void {
    try { h.fn(arg); } catch (e) {
      if (this.failed.has(h)) return;
      this.failed.add(h);
      console.error('a frame hook failed:', e);
    }
  }

  private hook<F>(list: Hook<F>[], order: number, fn: (f: F) => void): () => void {
    const h = { order, fn };
    list.push(h);
    list.sort((a, b) => a.order - b.order);
    return () => { const i = list.indexOf(h); if (i >= 0) list.splice(i, 1); };
  }
}

/** A cut of art that isn't there: a plain block of its size. */
function block(g: Painter, x: number, y: number, w: number, h: number): void {
  g.fillStyle = 'rgb(128 112 94)';
  g.fillRect(x, y, w, h);
  g.strokeStyle = 'rgb(40 32 26 / 0.8)';
  g.lineWidth = 1;
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

/** Draws with an opacity, for things fading in or out. */
export function faded(g: Painter, alpha: number, paint: () => void): void {
  if (alpha >= 1) { paint(); return; }
  g.globalAlpha = Math.max(0, alpha);
  paint();
  g.globalAlpha = 1;
}

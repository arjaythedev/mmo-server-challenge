/** Mouse and touch: a click throws and a right-click casts at the pointer; a thumb stick on the left, taps on the right throw there, two fingers zoom, wheels zoom. */

import type { Point } from '../content/data.js';
import type { InputHub } from './types.js';
import { snap } from './snap.js';

interface Stick { id: number; ox: number; oy: number; x: number; y: number; v: Point | null }
interface Tap { x0: number; y0: number; x: number; y: number; t0: number; pinched: boolean }

const STICK_R = 56, DEAD = 10, TAP_MS = 350, TAP_PX = 16, WHEEL_STEP = 80, PINCH_STEP = 30;

/** Keeps a pointer's events coming to `el` while it is down; a pointer that is already gone has nothing to keep. */
export const capture = (el: Element, id: number): void => { try { el.setPointerCapture(id); } catch { /* gone already */ } };

export class Pointer {
  stick: Stick | null;
  taps: Map<number, Tap>;
  wheel: { sum: number; at: number };
  pinch?: number;

  constructor(private readonly input: InputHub, private readonly canvas: HTMLCanvasElement) {
    this.stick = null;
    this.taps = new Map<number, Tap>();
    this.wheel = { sum: 0, at: 0 };
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => this.press(e));
    canvas.addEventListener('pointermove', (e) => this.drag(e));
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(t, (e) => this.lift(e));
    canvas.addEventListener('wheel', (e) => this.scroll(e), { passive: false });
  }

  release(): void {
    this.stick = null;
    this.taps.clear();
    this.showStick();
  }

  press(e: PointerEvent): void {
    if (e.pointerType === 'mouse') {
      this.input.aimAt(e.clientX, e.clientY);
      if (e.button === 0) this.input.on.action('throw');
      if (e.button === 2) this.input.on.action('jutsu');
      return;
    }
    e.preventDefault();
    capture(this.canvas, e.pointerId);
    if (!this.stick && e.clientX < innerWidth / 2) {
      this.stick = { id: e.pointerId, ox: e.clientX, oy: e.clientY, x: e.clientX, y: e.clientY, v: null };
      this.showStick();
      return;
    }
    this.taps.set(e.pointerId, { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t0: performance.now(), pinched: false });
    if (this.taps.size === 2) this.pinch = this.spread();
  }

  drag(e: PointerEvent): void {
    if (e.pointerType === 'mouse') { this.input.aimAt(e.clientX, e.clientY); return; }
    const s = this.stick;
    if (s && e.pointerId === s.id) {
      let dx = e.clientX - s.ox, dy = e.clientY - s.oy;
      const len = Math.hypot(dx, dy);
      if (len > STICK_R) { s.ox += (dx * (len - STICK_R)) / len; s.oy += (dy * (len - STICK_R)) / len; dx = e.clientX - s.ox; dy = e.clientY - s.oy; }
      Object.assign(s, { x: e.clientX, y: e.clientY });
      const v = len < DEAD ? null : snap(dx, dy);
      if (v?.[0] !== s.v?.[0] || v?.[1] !== s.v?.[1]) { s.v = v; this.input.on.steer(); }
      this.showStick();
      return;
    }
    const t = this.taps.get(e.pointerId);
    if (!t) return;
    Object.assign(t, { x: e.clientX, y: e.clientY });
    if (this.taps.size !== 2) return;
    const d = this.spread();
    if (Math.abs(d - this.pinch!) >= PINCH_STEP * 2) {
      this.input.on.action(d > this.pinch! ? 'zoomIn' : 'zoomOut');
      this.pinch = d;
    }
    for (const p of this.taps.values()) p.pinched = true;
  }

  lift(e: PointerEvent): void {
    if (e.pointerType === 'mouse') return;
    if (this.stick?.id === e.pointerId) { this.stick = null; this.showStick(); this.input.on.steer(); return; }
    const t = this.taps.get(e.pointerId);
    if (!t) return;
    this.taps.delete(e.pointerId);
    if (e.type === 'pointerup' && !t.pinched && performance.now() - t.t0 < TAP_MS && Math.hypot(t.x - t.x0, t.y - t.y0) < TAP_PX) { this.input.aimAt(t.x, t.y); this.input.on.action('throw'); }
  }

  spread(): number {
    const [a, b] = [...this.taps.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /** The thumb stick under the left thumb: a ring where it landed and a knob where it is. */
  showStick(): void {
    const el = document.getElementById('stick');
    if (!el) return;
    const s = this.stick;
    el.hidden = !s;
    if (!s) return;
    el.style.transform = `translate(${s.ox}px, ${s.oy}px)`;
    (el.firstElementChild as HTMLElement).style.transform = `translate(${s.x - s.ox}px, ${s.y - s.oy}px)`;
  }

  /** Wheels and trackpads: deltas add up to a zoom step, so a trackpad swipe doesn't race through every level. */
  scroll(e: WheelEvent): void {
    e.preventDefault();
    const now = performance.now(), w = this.wheel;
    if (now - w.at > 250) w.sum = 0;
    w.at = now;
    w.sum += e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1) * (e.ctrlKey ? 4 : 1);
    if (Math.abs(w.sum) < WHEEL_STEP) return;
    this.input.on.action(w.sum < 0 ? 'zoomIn' : 'zoomOut');
    w.sum = 0;
  }
}

import { relativeTo, type Asset } from '../core/assets.js';
import { KEYS, storage } from '../core/storage.js';
import type { Point } from '../content/data.js';

const HEAR = 320, REACH = 1400, MUFFLE = 3000, MAX_VOICES = 4;

export interface SfxSound { file: string; vol?: number; gap?: number; jitter?: number; hear?: number; reach?: number }

export interface SfxJson { sounds: Record<string, SfxSound> }

export interface PlayOptions { at?: Point; vol?: number; rate?: number; delay?: number }

/** The sound bank: how each sound plays (audio/sfx.json) and its file's bytes, decoded once sound may start. */
export interface SfxBank { json: SfxJson; raw: Map<string, ArrayBuffer> }

const manifest = relativeTo(import.meta.url).json<SfxJson>('sfx.json');

export const sfxBank: Asset<SfxBank> = {
  path: manifest.path,
  load: async () => {
    const json = await manifest.load(), raw = new Map<string, ArrayBuffer>();
    await Promise.all(Object.entries(json.sounds).map(async ([name, s]) => raw.set(name, await (await fetch(new URL(s.file, manifest.path))).arrayBuffer())));
    return { json, raw };
  },
};

/**
 * The sound effects of the bank (sfxBank). Browsers only let a page make sound after the player presses something, so
 * the files are fetched up front and decoded on the first key or click. A sound with `at` (world units) is quieter
 * the farther it is from `ear` (half as loud at `hear` units, silent at `reach`), duller too, as a distant sound loses
 * its highs, and panned to its side.
 */
export class Sfx {
  ear: () => Point;
  muted: boolean;
  volume: number;
  ctx: AudioContext | null;
  raw: Map<string, ArrayBuffer>;
  buf: Map<string, AudioBuffer>;
  last: Map<string, number>;
  voices: Map<string, number>;
  meta?: Record<string, SfxSound>;
  out?: GainNode;
  ready?: Promise<unknown[]>;

  constructor(ear: () => Point) {
    this.ear = ear;
    this.muted = storage.get(KEYS.mute) === '1';
    this.volume = 0.8;
    this.ctx = null;
    this.raw = new Map<string, ArrayBuffer>();
    this.buf = new Map<string, AudioBuffer>();
    this.last = new Map<string, number>();
    this.voices = new Map<string, number>();
    const wake = () => this.wake();
    addEventListener('keydown', wake);
    addEventListener('pointerdown', wake);
    addEventListener('pointerup', wake);
    addEventListener('touchend', wake);
  }

  /** The loaded bank's sounds, to decode now if sound has started, or on the first key or click. */
  use(bank: SfxBank): void {
    this.meta = bank.json.sounds;
    for (const [name, data] of bank.raw) this.raw.set(name, data);
    if (this.ctx) this.decode();
  }

  wake(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.out = this.ctx.createGain();
      this.out.gain.value = this.volume;
      this.out.connect(this.ctx.destination);
      this.ready = this.decode();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  decode(): Promise<unknown[]> {
    const all = [...this.raw].map(([name, data]) => this.ctx!.decodeAudioData(data).then((b) => this.buf.set(name, b), () => {}));
    this.raw.clear();
    return Promise.all(all);
  }

  /** 0 to 1, for the settings slider. */
  setVolume(v: number): void { this.volume = v; if (this.out) this.out.gain.value = v; }

  toggle(): boolean {
    this.muted = !this.muted;
    storage.set(KEYS.mute, this.muted ? '1' : '0');
    return !this.muted;
  }

  /** rate: playback speed (and pitch); delay: seconds from now. */
  play(name: string, { at, vol = 1, rate = 1, delay = 0 }: PlayOptions = {}): void {
    const ctx = this.ctx!, b = this.buf.get(name), m = this.meta?.[name];
    if (this.muted || !b || !m || ctx.state !== 'running') return;
    const now = performance.now(), busy = this.voices.get(name) ?? 0;
    if (now - (this.last.get(name) ?? -1e9) < (m.gap ?? 40) || busy >= MAX_VOICES) return;
    let gain = (m.vol ?? 0.5) * vol, pan = 0, d = 0;
    if (at) {
      const [ex, ey] = this.ear(), dx = at[0] - ex, reach = m.reach ?? REACH;
      d = Math.hypot(dx, at[1] - ey);
      if (d >= reach) return;
      gain *= Math.min(1, (reach - d) / (reach * 0.25)) / (1 + (d / (m.hear ?? HEAR)) ** 2);
      pan = Math.max(-1, Math.min(1, dx / 500)) * 0.7;
    }
    if (gain < 0.01) return;
    this.last.set(name, now);
    this.voices.set(name, busy + 1);
    const src = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner();
    src.buffer = b;
    src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * (m.jitter ?? 0));
    g.gain.value = gain;
    p.pan.value = pan;
    let tail: AudioNode = src;
    if (d > 200) {
      const lp = ctx.createBiquadFilter();
      lp.frequency.value = 12000 * 0.03 ** Math.min(1, d / MUFFLE);
      tail = src.connect(lp);
    }
    tail.connect(g).connect(p).connect(this.out!);
    src.onended = () => this.voices.set(name, (this.voices.get(name) ?? 1) - 1);
    src.start(ctx.currentTime + delay);
  }
}

// The music: one looping track at a time from the pack's (audio/ninja/music/, CC0), cross-faded when the game asks
// for another. Browsers start sound only after a key or a click, so a track asked for before then starts on the
// first one. Each file is fetched when first wanted, and kept.

import { relativeTo } from '../core/assets.js';

/** The tracks by the moment they are for. */
export const TRACKS = ['village', 'wild', 'shrine', 'raid', 'marsh', 'quiet'] as const;
export type Track = (typeof TRACKS)[number];

const FADE_S = 2.2, own = relativeTo(import.meta.url);

export class Music {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private readonly bufs = new Map<Track, Promise<AudioBuffer | null>>();
  private playing: { track: Track; src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private want: Track | null = null;
  private volume = 0.5;
  muted = false;

  constructor() {
    const wake = () => this.wake();
    for (const t of ['keydown', 'pointerdown', 'touchend'] as const) addEventListener(t, wake);
  }

  /** Plays a track (or silence for null), fading from the one playing. */
  play(track: Track | null): void {
    this.want = track;
    if (this.ctx) void this.switch();
  }

  get current(): Track | null { return this.want; }

  /** 0 to 1, for the settings slider. */
  setVolume(v: number): void { this.volume = v; if (this.out) this.out.gain.value = this.muted ? 0 : v; }

  mute(on: boolean): void { this.muted = on; this.setVolume(this.volume); }

  private wake(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
      this.setVolume(this.volume);
      void this.switch();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private load(track: Track): Promise<AudioBuffer | null> {
    let b = this.bufs.get(track);
    if (!b) {
      const ctx = this.ctx!;
      b = fetch(own.url(`ninja/music/${track}.ogg`)).then((r) => r.arrayBuffer()).then((d) => ctx.decodeAudioData(d)).catch(() => null);
      this.bufs.set(track, b);
    }
    return b;
  }

  private async switch(): Promise<void> {
    const want = this.want, ctx = this.ctx!;
    if (this.playing?.track === want) return;
    const old = this.playing;
    this.playing = null;
    if (old) { old.gain.gain.setTargetAtTime(0, ctx.currentTime, FADE_S / 3); old.src.stop(ctx.currentTime + FADE_S * 2); }
    if (!want) return;
    const buf = await this.load(want);
    if (!buf || this.want !== want || this.playing) return;
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = buf;
    src.loop = true;
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(1, ctx.currentTime, FADE_S / 3);
    src.connect(gain).connect(this.out!);
    src.start();
    this.playing = { track: want, src, gain };
  }
}

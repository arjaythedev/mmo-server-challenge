// The player's settings, kept in localStorage, and the page-wide CSS they set. The keys the player bound are kept here
// too (`binds`); what they mean is input/bindings.ts's.

import { KEYS, storage } from '../core/storage.js';

// The journal's open book (ui/pack/ui/journal.png), in its own pixels: it is drawn as large as the window allows.
const BOOK = [246, 183];
// The bestiary is the same size open, but its opening frames are taller: the cover swings up above the pages.
const BESTIARY_H = 264;

export interface Prefs {
  volume: number;
  /** The music's share of the volume, 0 to 1. */
  music: number;
  hudSize: number;
  tracker: boolean;
  damage: boolean;
  ownName: boolean;
  names: boolean;
  petNames: boolean;
  barFade: boolean;
  tooltips: boolean;
  shake: boolean;
  reducedMotion: boolean;
  largeText: boolean;
  contrast: boolean;
  dev: number;
  devTeleport: boolean;
  /** The player's own keys by action, over the defaults in input/bindings.ts. */
  binds: Partial<Record<string, string[]>>;
}

export type PrefKey = keyof Prefs;

export type PrefsListener = (k: PrefKey, val: Prefs[PrefKey]) => void;

export const DEFAULTS: Prefs = {
  volume: 0.8,
  music: 0.5,
  hudSize: 0,
  tracker: true,
  damage: true,
  ownName: false,
  names: true,
  petNames: true,
  barFade: true,
  tooltips: true,
  shake: true,
  reducedMotion: false,
  largeText: false,
  contrast: false,
  dev: 0,
  devTeleport: true,
  binds: {},
};

const load = (): Prefs => ({ ...DEFAULTS, ...storage.json<Partial<Prefs>>(KEYS.prefs, {}) });

export class PrefStore {
  v: Prefs;
  subs: PrefsListener[];
  declare px: number;
  declare tpxBase: number;
  declare tpx: number;
  declare padPx: number;
  declare bookPx: number;
  declare bestiaryPx: number;

  constructor() {
    this.v = load();
    this.subs = [];
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => this.apply());
  }

  get<K extends PrefKey>(k: K): Prefs[K] { return this.v[k]; }

  set<K extends PrefKey>(k: K, val: Prefs[K]): void {
    this.v[k] = val;
    storage.setJson(KEYS.prefs, this.v);
    this.apply();
    for (const f of this.subs) f(k, val);
  }

  on(f: PrefsListener): void { this.subs.push(f); }

  /**
   * The interface's pixel art is drawn at a whole number of screen pixels per art pixel, so it stays sharp: the size
   * picked in Settings, or by default 3 on a big window, 2 on most and smaller on a phone.
   */
  hudPx(): number {
    const dpr = devicePixelRatio || 1, auto = innerWidth >= 1500 && innerHeight >= 860 ? 3 : Math.min(innerWidth, innerHeight) >= 560 ? 2 : 4 / 3;
    return Math.max(1, Math.round((this.v.hudSize || auto) * dpr)) / dpr;
  }

  /** CSS for the settings that change the whole page. */
  apply(): void {
    const s = document.documentElement.style, c = document.body.classList;
    const dpr = devicePixelRatio || 1;
    this.px = this.hudPx();
    s.setProperty('--px', `${this.px}px`);
    s.setProperty('--pxn', String(this.px));
    this.tpxBase = this.px >= 2.5 ? Math.round(this.px * (2 / 3) * dpr) / dpr : this.px;
    this.tpx = this.v.largeText ? Math.max(this.tpxBase + 1 / dpr, Math.round(this.tpxBase * 1.25 * dpr) / dpr) : this.tpxBase;
    s.setProperty('--tpx', `${this.tpx}px`);
    s.setProperty('--tpxn', String(this.tpx));
    this.padPx = Math.max(1, Math.round(2 * dpr)) / dpr;
    this.bookPx = Math.max(1, Math.floor(Math.min((innerWidth - 64) / BOOK[0], (innerHeight - 120) / BOOK[1]) * dpr)) / dpr;
    s.setProperty('--bk', `${this.bookPx}px`);
    this.bestiaryPx = Math.max(1, Math.floor(Math.min((innerWidth - 64) / BOOK[0], (innerHeight - 40) / BESTIARY_H) * dpr)) / dpr;
    s.setProperty('--bb', `${this.bestiaryPx}px`);
    s.setProperty('--pad-px', `${this.padPx}px`);
    c.toggle('big-text', this.v.largeText);
    c.toggle('contrast', this.v.contrast);
    c.toggle('calm', this.v.reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches);
    c.toggle('no-tracker', !this.v.tracker);
    c.toggle('no-tips', !this.v.tooltips);
    c.toggle('bar-fade', this.v.barFade);
  }

  calm(): boolean { return document.body.classList.contains('calm'); }
}

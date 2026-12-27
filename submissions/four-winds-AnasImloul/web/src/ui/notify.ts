// Messages to the player: toasts (a line at the top that fades) and banners (a big moment over the action bar, one at a time,
// a wood board with its title in the pack's display font).

import { $ } from '../core/dom.js';
import type { Panels } from './panels.js';
import type { PrefStore } from '../settings/prefs.js';
import { uiArt } from './icons.js';
import { pixelText } from './pixelfont.js';

export type ToastKind = '' | 'gold' | 'bad';
/**
 * gold: something won (a rank, a shrine, a fortune); bond: a friend's doing (a duel, a pet); alpha: danger (a raid,
 * an oni, a bounty on you); region: a place you walk into, its name alone; clan: your clan's news, in `clan`'s colour;
 * bad: something lost.
 */
export type BannerKind = 'gold' | 'bond' | 'alpha' | 'region' | 'clan' | 'bad' | 'milestone';

const EMBLEM: Record<BannerKind, string> = {
  milestone: 'items/Symbol/Upgrade.png', gold: 'items/Treasure/GoldCup.png', bond: 'Emote/emote8.png', alpha: 'skill/Spell/Explosion.png', region: 'items/Other/Moon.png',
  clan: 'items/Other/Stamp.png', bad: 'items/Symbol/Downgrade.png',
};
const TITLE: Record<BannerKind, string> = { milestone: '#ffda78', gold: '#ffe18d', bond: '#8feff1', alpha: '#ff9554', region: '#fff4dc', clan: '#ffffff', bad: '#ef9597' };

interface Banner { title: string; sub: string; kind: BannerKind; clan?: string }

export class Notify {
  private readonly banners: Banner[] = [];

  /** prefs: for the HUD's pixel size, which the banner title is drawn at. */
  constructor(private readonly prefs: PrefStore, private readonly panels: Panels) {
    addEventListener('resize', () => this.fitToasts());
  }

  resume(): void {
    if (this.banners.length && $('#banner').hidden) this.nextBanner();
  }

  toast(html: string, kind: ToastKind = ''): void {
    const box = $('#toasts'), d = document.createElement('div');
    d.className = `toast ${kind}`;
    d.innerHTML = html;
    for (const old of box.children) {
      if (old.innerHTML === d.innerHTML && old.className === d.className) { old.remove(); break; }
    }
    box.prepend(d);
    setTimeout(() => d.classList.add('out'), 2600);
    setTimeout(() => d.remove(), 3200);
    while (box.children.length > 3) box.lastChild?.remove();
    this.fitToasts();
  }

  /** A banner; for the clan kind, `clan` is the clan's colour. */
  banner(title: string, sub = '', kind: BannerKind = 'gold', clan?: string): void {
    if (this.banners.some(b => b.title === title && b.kind === kind && b.sub === sub)) return;
    if (kind === 'region' && this.banners.length) return;
    this.banners.push({ title, sub, kind, ...(clan ? { clan } : {}) });
    if (this.banners.length === 1) this.nextBanner();
  }

  /** While a banner is up, an older toast that would run into it leaves early; the newest always stays. */
  private fitToasts(): void {
    const el = $('#banner');
    const top = Math.min(innerHeight * .45, el.hidden ? Infinity : el.getBoundingClientRect().top - 12);
    for (const t of [...$('#toasts').children].slice(1)) {
      if (t.classList.contains('out') || t.getBoundingClientRect().bottom <= top) continue;
      t.remove();
    }
  }

  private nextBanner(): void {
    const b = this.banners[0], el = $('#banner');
    if (!b) { el.hidden = true; return; }
    if (b.kind === 'milestone' && this.panels.current) { el.hidden = true; return; }
    el.className = `${b.kind} show`;
    el.style.setProperty('--clan', b.clan ?? '');
    $('.emb', el).replaceWith(Object.assign(document.createElement('img'), { className: 'emb px', src: uiArt(EMBLEM[b.kind]), alt: '' }));
    const title = $('.btitle', el), dpr = devicePixelRatio || 1;
    const k = Math.max(2, Math.round((b.kind === 'region' ? 1.25 : 1.6) * this.prefs.tpx * dpr));
    const art = pixelText(b.title, b.kind === 'clan' && b.clan ? b.clan : TITLE[b.kind], k);
    if (art) { art.setAttribute('aria-label', b.title); title.replaceChildren(art); } else title.textContent = b.title;
    $('.bsub', el).innerHTML = b.sub;
    el.hidden = false;
    this.fitToasts();
    const hold = b.kind === 'region' ? 2200 : 3200;
    setTimeout(() => el.classList.replace('show', 'hide'), hold);
    setTimeout(() => { this.banners.shift(); this.nextBanner(); }, hold + 480);
  }
}

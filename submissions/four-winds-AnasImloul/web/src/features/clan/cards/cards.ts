// The four clans as cards, used by the first-join pick and the dojo's clan change: each with its ninja walking toward
// you on a little canvas, its portrait, element, home, jutsu, and the clans it hunts and is hunted by.

import { clanOf, hunterOf, preyOf, regionName, regionOf, spriteName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $$, esc, replay } from '../../../core/dom.js';
import { painterOf } from '../../../render/painter.js';
import { drawChar, faceArt } from '../../../render/sprites.js';
import { clanCounts } from '../model.js';

export class ClanCards {
  selected = 0;
  private mine = -1;

  constructor(private readonly ctx: Context, private readonly root: HTMLElement, private readonly changed: () => void) {
    const { game } = ctx;
    root.innerHTML = game.clans.map((c) => {
      const prey = preyOf(game, c.id), hunter = hunterOf(game, c.id), home = regionName(regionOf(c.village[0], c.village[1]));
      return `<button type="button" class="cc-card" data-clan="${c.id}" style="--clan: ${c.colour}">
        <kbd class="cc-key keys-only">${c.id + 1}</kbd>
        <span class="cc-stage"><canvas width="48" height="48"></canvas><img class="cc-face" src="${faceArt(spriteName(c.sprite))}" alt=""></span>
        <b class="cc-name">${esc(c.name)}</b>
        <span class="cc-el">${esc(cap(c.element))} · ${esc(home)}</span>
        <span class="cc-jutsu">${esc(c.jutsu)}<br>${esc(c.second)}</span>
        <span class="cc-hunt">Hunts <i style="color: ${prey.colour}">${esc(prey.name)}</i><br>Hunted by <i style="color: ${hunter.colour}">${esc(hunter.name)}</i></span>
        <span class="cc-count"></span>
      </button>`;
    }).join('');
    root.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-clan]');
      if (b) this.select(Number(b.dataset['clan']));
    });
  }

  /** Marks your current clan and starts the selection on it. */
  reset(mine: number): void {
    this.mine = mine;
    for (const b of $$('[data-clan]', this.root)) b.classList.toggle('mine', Number(b.dataset['clan']) === mine);
    this.select(mine, false);
    this.counts();
  }

  select(clan: number, loud = true): void {
    this.selected = clanOf(this.ctx.game, clan).id;
    for (const b of $$('[data-clan]', this.root)) {
      const on = Number(b.dataset['clan']) === this.selected;
      b.classList.toggle('on', on);
      if (on && loud) replay(b, 'on');
    }
    if (loud) this.changed();
  }

  /** Steps the selection left or right. */
  step(d: number): void { this.select((this.selected + d + 4) % 4); }

  get isMine(): boolean { return this.selected === this.mine; }

  /** Keeps the "in sight" counts current. */
  counts(): void {
    const n = clanCounts(this.ctx);
    for (const b of $$('[data-clan]', this.root)) {
      const c = Number(b.dataset['clan']), el = b.querySelector('.cc-count');
      if (el) el.textContent = `${n[c] ?? 0} in sight`;
    }
  }

  /** Draws the ninjas: the selected one runs, the rest stroll; every so often one turns to look around. */
  draw(now: number): void {
    for (const cv of $$<HTMLCanvasElement>('canvas', this.root)) {
      const card = cv.closest<HTMLElement>('[data-clan]'), clan = clanOf(this.ctx.game, Number(card?.dataset['clan']));
      const on = clan.id === this.selected, g = painterOf(cv);
      g.imageSmoothingEnabled = false;
      g.clearRect(0, 0, cv.width, cv.height);
      const beat = Math.floor(now / (on ? 110 : 200)), look = Math.floor((now / 1400 + clan.id) % 6);
      const facing = on ? 0 : look === 4 ? 1 : look === 5 ? 2 : 0, hop = on && beat % 8 === 0 ? -3 : 0;
      g.fillStyle = 'rgb(0 0 0 / 0.3)';
      g.beginPath();
      g.ellipse(24, 44, 10, 3, 0, 0, Math.PI * 2);
      g.fill();
      drawChar(g, spriteName(clan.sprite), 24, 45 + hop, facing, on && beat % 16 === 0 ? 'throw' : 'walk', beat, 2);
    }
  }
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

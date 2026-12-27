// The emote wheel (G): 30 emotes in two rings. Hover or arrow keys (a pad's d-pad) move the pick, a click, Enter or
// the pad's A shows it; 1 to 9 and 0 pick the inner ring at once. G again shows the one you're on; Escape closes.

import type { Context } from '../../../core/context.js';
import { $ } from '../../../core/dom.js';
import type { ModalHandler } from '../../../input/input.js';
import { emoteArt } from '../../../ui/icons.js';

declare module '../../../core/commands.js' {
  interface GameCommands { emotes: () => void }
}

const INNER = 10;

export function installWheel({ commands, input, store, game }: Context): void {
  const el = $('#emote-wheel'), ring = $('#ew-ring'), big = $<HTMLImageElement>('#ew-big'), tip = $('#ew-tip');
  const me = store.state.player, count = Math.min(30, game.emotes);
  let on = -1;

  const cells = Array.from({ length: count }, (_, i) => {
    const inner = i < INNER, n = inner ? INNER : count - INNER, k = inner ? i : i - INNER;
    const a = -Math.PI / 2 + (k / n) * Math.PI * 2 + (inner ? 0 : Math.PI / n);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ew-cell';
    b.style.setProperty('--x', `calc(${Math.cos(a).toFixed(3)} * var(${inner ? '--r1' : '--r2'}))`);
    b.style.setProperty('--y', `calc(${Math.sin(a).toFixed(3)} * var(${inner ? '--r1' : '--r2'}))`);
    b.innerHTML = `<img class="px" src="${emoteArt(i)}" alt="emote ${i + 1}">${inner ? `<kbd>${(i + 1) % 10}</kbd>` : ''}`;
    b.addEventListener('pointerenter', () => hover(i));
    b.addEventListener('click', (e) => { e.stopPropagation(); pick(i); });
    ring.append(b);
    return b;
  });

  const hover = (i: number) => {
    if (on >= 0) cells[on]?.classList.remove('on');
    on = i;
    cells[i]?.classList.add('on');
    big.src = emoteArt(i);
    big.hidden = false;
    tip.textContent = i < INNER ? `Key ${(i + 1) % 10}` : 'Click or Enter';
  };

  const close = () => {
    if (el.hidden) return;
    el.hidden = true;
    input.grab(null);
  };

  const pick = (i: number) => {
    close();
    commands.run('social.emote', i);
  };

  /** Left and right walk around a ring; up and down hop between the rings. */
  const step = (key: string) => {
    const i = on < 0 ? 0 : on, inner = i < INNER, n = inner ? INNER : count - INNER, k = inner ? i : i - INNER;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const nk = (k + (key === 'ArrowRight' ? 1 : n - 1)) % n;
      hover(inner ? nk : INNER + nk);
    } else {
      hover(inner ? INNER + Math.min(count - INNER - 1, k * 2) : Math.floor(k / 2));
    }
  };

  const keys: ModalHandler = (e) => {
    const key = e.key;
    e.preventDefault();
    if (key === 'Escape' || key.toLowerCase() === 'g') { if (key !== 'Escape' && on >= 0) pick(on); else close(); return; }
    if (key === 'Enter' || key === ' ') { if (on >= 0) pick(on); return; }
    if (/^[0-9]$/.test(key)) { const i = (Number(key) + 9) % 10; if (i < count) pick(i); return; }
    if (key.startsWith('Arrow')) step(key);
    else if (/^[wasd]$/i.test(key)) step({ w: 'ArrowUp', s: 'ArrowDown', a: 'ArrowLeft', d: 'ArrowRight' }[key.toLowerCase()]!);
  };

  el.addEventListener('click', close);

  commands.register('emotes', () => {
    if (!el.hidden) { if (on >= 0) pick(on); else close(); return; }
    if (!me.joined) return;
    el.hidden = false;
    if (on >= 0) cells[on]?.classList.remove('on');
    on = -1;
    big.hidden = true;
    tip.textContent = 'Pick an emote';
    input.grab(keys);
  });
}

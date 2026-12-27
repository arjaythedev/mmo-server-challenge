// T pulls an omikuji: the box shakes as the pull goes out, and when RESULT comes back a paper slip slides out and
// unrolls with the fortune's name in its rarity's colour, the ryo it gave, sparkles by rarity and, for legendary and
// mythic, a flash over the whole screen and the outfit token it brought.

import { spriteName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc, replay } from '../../../core/dom.js';
import { charName } from '../../../render/sprites.js';
import { charCanvas } from '../previews.js';
import { FORTUNE_RYO, PULL_MS, RARITY, num, pretty } from '../model.js';

declare module '../../../core/commands.js' {
  interface GameCommands {
    /** Pulls an omikuji fortune (the core USE). */
    fortune: () => void;
  }
}

const SPARKS = [5, 9, 16, 26, 44, 80];

export function installFortune(ctx: Context): void {
  const { bus, server, commands, game } = ctx;
  const el = $('#fortune'), name = $('#fortune-name'), rarity = $('#fortune-rarity'), ryo = $('#fortune-ryo');
  const token = $('#fortune-token'), count = $('#fortune-count'), burst = $('#fortune-burst');
  let last = -1e9, pulls = 0, hide = 0, waiting = 0, stash: number | null = null;

  const holdFor = (ms: number) => {
    clearTimeout(hide);
    hide = window.setTimeout(() => {
      el.classList.add('leave');
      hide = window.setTimeout(() => { el.hidden = true; el.className = ''; token.hidden = true; }, 400);
    }, ms);
  };

  commands.register('fortune', () => {
    const now = performance.now();
    if (now - last < PULL_MS) { if (!el.hidden) replay($('#fortune-box'), 'fortune-nudge'); return; }
    last = now;
    server.fortune();
    clearTimeout(waiting);
    el.className = 'shaking';
    token.hidden = true;
    el.hidden = false;
    bus.emit('economy:pull');
    waiting = window.setTimeout(() => { if (el.classList.contains('shaking')) holdFor(0); }, 2000);
    clearTimeout(hide);
  });

  server.onReject('fortune', (r) => (r === 'use-too-soon' ? 'quiet' : false));

  bus.on('net:result', ({ outcome, balance }) => {
    const o = Math.max(0, Math.min(5, outcome)), reward = FORTUNE_RYO[o] ?? 0;
    pulls++;
    clearTimeout(waiting);
    el.hidden = false;
    el.className = `reveal r${o}${o >= game.fortune.token_from ? ' big' : ''}`;
    rarity.textContent = RARITY[o] ?? '';
    name.textContent = game.fortune.names[o] ?? 'Fortune';
    ryo.innerHTML = `+${num(reward)} ryo`;
    count.textContent = `Fortune #${pulls} · box ${num(balance)}`;
    sparkle(burst, SPARKS[o] ?? 5, o);
    bus.emit('economy:fortune', { outcome: o, ryo: reward, pulls });
    holdFor(2200 + o * 500);
    if (stash !== null) { showToken(stash); stash = null; }
  });

  const showToken = (outfit: number) => {
    const o = game.outfits[outfit];
    if (!o) return;
    token.innerHTML = `${charCanvas(charName(spriteName(o.sprite)), 48)}<span>${RARITY[o.rarity]} outfit<br><b>${esc(pretty(o.sprite))}</b><br>Equip in Wardrobe</span>`;
    token.hidden = false;
    holdFor(4500);
  };

  bus.on('economy:token', ({ outfit, fromFortune }) => {
    if (!fromFortune) return;
    if (el.classList.contains('shaking')) stash = outfit;
    else showToken(outfit);
  });
}

/** Sparks flying out of the slip: more and brighter the rarer the fortune. */
function sparkle(box: HTMLElement, n: number, o: number): void {
  box.replaceChildren();
  if (document.body.classList.contains('calm')) return;
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i'), a = Math.random() * Math.PI * 2, r = 30 + Math.random() * (40 + o * 30);
    s.className = 'fortune-spark';
    s.style.cssText = `--dx: ${Math.cos(a) * r}px; --dy: ${Math.sin(a) * r - 20}px; --h: ${o >= 5 ? Math.floor(Math.random() * 360) : o >= 4 ? 42 + Math.random() * 12 : 40 + o * 60}; --life: ${0.6 + Math.random() * 0.6}s`;
    box.append(s);
  }
}

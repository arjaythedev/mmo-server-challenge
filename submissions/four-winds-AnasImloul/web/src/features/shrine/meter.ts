// The meter at the top of the screen: the shrine's region, the time to its bell (pulsing near the end), where it is
// from you and what to do about it, and while you're near, every clan's share of the ring and who stands in it.

import { clanOf, regionName, regionOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { $, $$, maybe } from '../../core/dom.js';
import { MODE } from '../../net/index.js';
import { uiArt } from '../../ui/icons.js';
import { colourOf, standing } from './look.js';
import { bellLeft, compass, inRing, meterLive, shares } from './model.js';

const clock = (ms: number): string => { const t = Math.ceil(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

export function installMeter(ctx: Context): void {
  const { bus, render, store, game } = ctx, s = store.state.shrine, me = store.state.player;
  const el = maybe('#shrine-meter');
  if (!el) return;
  $<HTMLImageElement>('.sm-moon', el).src = uiArt('skill/Meteo/Moon.png');
  $<HTMLImageElement>('.sm-bell-ico', el).src = uiArt('items/Symbol/Note.png');
  const region = $('.sm-region', el), time = $('.sm-time', el), arrow = $('.sm-arrow', el), line = $('.sm-line', el), race = $('.sm-race', el);
  const phase = $('.sm-kicker', el), clockBar = $('.sm-clock i', el);
  const bars = $$('.sm-bar i', el), clans = $$('.sm-clan', el);
  clans.forEach((c, i) => { c.title = clanOf(game, i).name; c.querySelector('i')!.after(c.title); c.style.color = colourOf(ctx, i); });
  bars.forEach((b, i) => { b.style.background = colourOf(ctx, i); });

  let shownTime = '', shownLine = '', told = 0, inside = false, state = '';
  const say = (text: string) => { if (text !== shownLine) { shownLine = text; line.textContent = text; } };
  const mode = (m: string) => { if (m !== state) { el.classList.remove('far', 'here', 'inside', 'losing'); if (m) el.classList.add(...m.split(' ')); state = m; } };

  const showRegion = () => { region.textContent = s.known ? regionName(regionOf(s.x, s.y)) : 'Waiting for the moon'; };
  bus.on('shrine:rose', showRegion);
  showRegion();

  bus.on('shrine:meter', () => {
    const sh = shares(s.points);
    bars.forEach((b, i) => { b.style.width = `${(sh[i] ?? 0) * 100}%`; });
    clans.forEach((c, i) => {
      c.querySelector('b')!.textContent = String(s.standing[i] ?? 0);
      c.classList.toggle('mine', i === me.clan);
      c.classList.toggle('lead', i === s.leader);
    });
  });

  render.onFrame(20, (now) => {
    const left = bellLeft(s, now), t = s.bellAt ? clock(left) : '--:--';
    if (t !== shownTime) {
      shownTime = t;
      time.textContent = t;
      const seconds = Math.ceil(left / 1000);
      phase.textContent = s.bellAt && seconds <= 10 ? 'Final bell' : 'Moon Shrine';
      clockBar.style.width = Math.min(100, seconds * 100 / 60) + '%';
    }
    el.classList.toggle('soon', s.bellAt > 0 && left < 10_000);
    el.classList.toggle('last', s.bellAt > 0 && left < 5_000);
    const sec = Math.ceil(left / 1000);
    if (s.bellAt && sec <= 5 && sec >= 1 && sec !== told) { told = sec; bus.emit('shrine:countdown', { left: sec }); }
    if (sec > 5) told = 0;

    const live = meterLive(s, now);
    if (race.hidden === live) race.hidden = !live;
    const at = standing(ctx, now);
    if (!s.known || !at) { mode(''); say(s.known ? 'The Moon Shrine has risen' : 'Find the Moon Shrine'); return; }
    const dx = s.x - at[0], dy = s.y - at[1], d = Math.hypot(dx, dy), here = inRing(s, at) && me.mode !== MODE.spirit;
    if (here !== inside) { inside = here; bus.emit('shrine:ring', { inside }); }
    arrow.style.setProperty('--dir', `${Math.round((Math.atan2(dy, dx) * 180) / Math.PI)}deg`);
    if (inside) {
      const lead = live ? s.leader : -1, mine = lead === me.clan;
      mode(lead >= 0 && !mine ? 'here inside losing' : 'here inside');
      const contest = s.standing.some((n, i) => n > 0 && i !== me.clan);
      const status = lead < 0 ? 'Hold until the bell' : mine ? (contest ? 'Defend your lead' : 'Hold until the bell')
        : clanOf(game, lead).name + ' leads';
      say('In ring · ' + status);
    } else if (d > s.radius * 2.5) {
      mode('far');
      say(`${Math.round(d - s.radius).toLocaleString('en')} paces ${compass(dx, dy)} · Reach the ring`);
    } else {
      mode('');
      say(me.mode === MODE.spirit ? 'Your spirit cannot hold the ring' : 'Step into the ring!');
    }
  });
}

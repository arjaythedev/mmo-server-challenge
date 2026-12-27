import type { Context } from '../../core/context.js';
import { $, $$, esc } from '../../core/dom.js';
import { MODE } from '../../net/index.js';
import { icon } from '../../ui/icons.js';
import { drawBadge } from '../../ui/standings.js';
import { glide } from '../../world/move.js';
import type { MapState } from './model.js';
import { destinations, type Destination } from './destinations.js';

declare module '../../core/commands.js' {
  interface GameCommands {
    'map.track': (id: string) => void;
  }
}

const compass = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];

export function installTravel(ctx: Context, state: MapState): void {
  const { bus, store, render, commands, ui } = ctx;
  const mv = store.state.movement;
  const list = $('#map-list'), buttons = $('#map-badges'), legend = $('.legend-map');
  const pin = $('#waypoint'), detail = $('#waypoint-detail'), arrow = $('#waypoint-arrow');
  const tabs = $$('#map-tabs button'), foot = $('#map-route'), follow = $('#map-follow');
  let places = destinations(ctx), tab = 'games', last = 0;
  const distance = (d: Destination) => Math.round(Math.hypot(mv.to[0] - d.at[0], mv.to[1] - d.at[1]));
  const visibility = () => {
    pin.hidden = !state.goal || !!ui.panels.current || store.state.player.mode === MODE.spirit;
  };
  const select = () => {
    const goal = state.goal;
    for (const b of $$('[data-place]', $('#map'))) b.setAttribute('aria-pressed', String(b.dataset['place'] === goal?.id));
    foot.hidden = !goal;
    visibility();
    if (goal) {
      $('#waypoint-name').textContent = goal.name;
      follow.textContent = 'Follow · ' + goal.name;
      last = -Infinity;
    }
  };
  const show = () => {
    for (const b of tabs) b.setAttribute('aria-pressed', String(b.dataset['tab'] === tab));
    legend.hidden = tab !== 'legend';
    list.hidden = !legend.hidden;
    list.replaceChildren();
    buttons.replaceChildren();
    buttons.hidden = tab !== 'games';
    $('#map-tip').textContent = ctx.prefs.get('devTeleport') && commands.run('dev.state')?.ready
      ? 'Choose a destination · Distances in paces' : 'Choose a destination or pin the map';
    for (const d of places) {
      if (d.game && tab === 'games') {
        const b = document.createElement('button');
        b.dataset['place'] = d.id;
        b.title = d.name;
        b.setAttribute('aria-label', d.name);
        b.style.left = d.at[0] / 100 + '%';
        b.style.top = d.at[1] / 100 + '%';
        b.style.setProperty('--tone', d.game[3]);
        const badge = document.createElement('canvas');
        badge.width = badge.height = 16;
        drawBadge(badge, d.game);
        b.append(badge);
        buttons.append(b);
      }
      if (tab !== (d.game ? 'games' : 'places')) continue;
      const row = document.createElement('button');
      row.dataset['place'] = d.id;
      row.style.setProperty('--tone', d.game?.[3] ?? '#ffda87');
      row.innerHTML = `<span>${d.art ? icon(d.art, 24) : '<canvas width="16" height="16"></canvas>'}</span>
        <span>${esc(d.name)}<small>${esc(d.area)}</small></span><i></i>`;
      if (d.game) drawBadge(row.querySelector('canvas')!, d.game);
      list.append(row);
    }
    list.scrollTop = 0;
    select();
    distances();
  };
  function distances() {
    for (const b of $$('button', buttons)) {
      const d = places.find(p => p.id === b.dataset['place'])!;
      b.classList.toggle('nearby', distance(d) < 730);
    }
    for (const row of $$('button', list)) {
      const d = places.find(p => p.id === row.dataset['place'])!;
      const n = distance(d), text = n <= d.radius ? 'Here' : n.toLocaleString('en-US');
      const el = row.querySelector('i')!;
      if (el.textContent !== text) el.textContent = text;
    }
  }
  const track = (d: Destination | null) => {
    state.goal = d;
    select();
  };
  const refresh = () => {
    places = destinations(ctx);
    const goal = state.goal;
    if (goal && goal.id !== 'pin') track(places.find(d => d.id === goal.id) ?? null);
    if (ui.panels.isOpen('map')) show();
  };
  bus.on('clan:changed', refresh);
  bus.on('shrine:rose', refresh);
  bus.on('raid:changed', refresh);
  bus.on('player:profile', ({ first }) => { if (first) refresh(); });
  bus.on('ui:opened', ({ id }) => {
    pin.hidden = true;
    if (id === 'map') {
      tab = state.goal && !state.goal.game ? 'places' : 'games';
      refresh();
    }
  });
  bus.on('ui:closed', visibility);
  bus.on('player:vitals', visibility);
  commands.register('map.track', id => {
    const d = places.find(p => p.id === id);
    if (!d) { ui.notify.toast('That destination is unavailable.'); return; }
    track(d);
    ui.panels.close();
  });
  bus.on('map:picked', ({ cx, cy }) => {
    if (ctx.prefs.get('devTeleport') && commands.run('dev.state')?.ready) return;
    if (tab === 'games') { tab = 'places'; show(); }
    track({ id: 'pin', name: 'Map pin', area: '', at: [cx * 25 + 12.5, cy * 25 + 12.5], radius: 60 });
  });
  for (const b of tabs) b.onclick = () => { tab = b.dataset['tab']!; show(); };
  $('#map').addEventListener('click', e => {
    const id = (e.target as Element).closest<HTMLElement>('[data-place]')?.dataset['place'];
    if (!id) return;
    track(places.find(p => p.id === id) ?? null);
  });
  follow.onclick = () => ui.panels.close();
  $('#map-clear').onclick = $('#waypoint-clear').onclick = () => track(null);
  $('#waypoint-open').onclick = () => commands.run('map');

  render.onFrame(79, now => {
    if (now - last < 100) return;
    last = now;
    if (ui.panels.isOpen('map')) distances();
    const d = state.goal;
    if (!d || pin.hidden) return;
    const [x, y] = glide(mv, now), dx = d.at[0] - x, dy = d.at[1] - y, n = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx), dir = compass[Math.round(angle * 4 / Math.PI) & 7];
    const here = n <= d.radius;
    const text = here ? 'Arrived' : dir + ' · ' + Math.round(n).toLocaleString('en-US') + ' paces';
    if (detail.textContent !== text) detail.textContent = text;
    arrow.style.transform = 'rotate(' + angle + 'rad)';
    pin.classList.toggle('arrived', here);
  });
}
